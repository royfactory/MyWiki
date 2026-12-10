import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import type { Database } from '@libro/db';
import type { SearchProvider } from '@libro/providers';
import {
  QuickSearchQuery,
  QuickSearchResponse,
  SearchBody,
  SearchResponse,
  type Match,
  type PageIcon,
  type PageKind,
  type SearchSnippet,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB, SEARCH } from '../../common/infra/tokens.js';
import {
  PermissionService,
  uuidArray,
  visibleClause,
} from '../../common/permission/permission.service.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getPage } from '../pages/page.repo.js';
import { PagesService } from '../pages/pages.service.js';
import { UserRefs } from '../users/user-refs.js';
import { loadVerification } from '../verifications/verification.repo.js';
import { timeSearch } from '../../common/metrics/metrics.js';

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** 대소문자 무시 일치 위치 (최대 n개) */
export function findMatches(text: string, q: string, n = 20): Match[] {
  const out: Match[] = [];
  if (!q) return out;
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  let i = hay.indexOf(needle);
  while (i >= 0 && out.length < n) {
    out.push([i, i + needle.length]);
    i = hay.indexOf(needle, i + needle.length);
  }
  return out;
}

const CONTEXT = 60;
/** 일치 구절: 앞뒤 문맥을 잘라 구절 안 오프셋으로 다시 맞춘다 */
function snippetAt(
  text: string,
  m: Match,
  q: string,
): { text: string; matches: Match[]; start: number } {
  const start = Math.max(0, m[0] - CONTEXT);
  const end = Math.min(text.length, m[1] + CONTEXT);
  const piece = text.slice(start, end);
  return { text: piece, matches: findMatches(piece, q, 5), start };
}

/** body_text 오프셋 → blockId (block_offsets[i] ≤ pos 인 가장 큰 i) */
function blockAt(offsets: number[], blockIds: string[], pos: number): string | null {
  let idx = -1;
  for (let i = 0; i < offsets.length; i++) if (offsets[i]! <= pos) idx = i;
  return idx >= 0 ? blockIds[idx] || null : null;
}

/** SRCH-01~03 (04 §8.4) */
@Controller('search')
export class SearchController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(SEARCH) private readonly search: SearchProvider,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(PagesService) private readonly pages: PagesService,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  private async summary(a: Actor, ids: string[]) {
    const vis = await this.perms.visibility(a);
    const seeTs = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
    const out = new Map<
      string,
      {
        summary: {
          id: string;
          title: string;
          icon: PageIcon | null;
          kind: PageKind;
          teamspace: { id: string; name: string; icon: string | null } | null;
        };
        path: Awaited<ReturnType<PagesService['breadcrumb']>>['items'];
        updatedAt: string;
        updatedBy: string | null;
      }
    >();
    const memo = new Map();
    // 안정화(NFR-04): 결과마다 순서대로 기다리면(페이지·권한·경로 질의 6~8번 × 20개) 검색 지연의 절반이 됐다 → 결과끼리 함께
    const each = await Promise.all(
      ids.map(async (id) => {
        const row = await getPage(this.db, a.workspaceId, id);
        // SRCH-03 색인에서 걸러진 뒤 can()으로 한 번 더
        if (!row || row.deleted_at || !(await this.perms.pageRole(a, id, memo))) return null;
        const bc = await this.pages.breadcrumb(a, row);
        const ts =
          row.teamspace_id && seeTs.has(row.teamspace_id) && bc.root.type === 'teamspace'
            ? { id: bc.root.id, name: bc.root.name, icon: bc.root.icon }
            : null;
        return [
          id,
          {
            summary: { id, title: row.title, icon: row.icon, kind: row.kind, teamspace: ts },
            path: bc.items.slice(0, -1),
            updatedAt: iso(row.updated_at),
            updatedBy: row.updated_by,
          },
        ] as const;
      }),
    );
    for (const e of each) if (e) out.set(e[0], e[1]);
    return out;
  }

  /** SRCH-01 제목 검색: 제목 일치도 → 최근 방문 → 최근 수정. q가 비면 최근 방문 10개 */
  @Perm('member')
  @Get('quick')
  async quick(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(QuickSearchQuery)) q: z.output<typeof QuickSearchQuery>,
  ): Promise<QuickSearchResponse> {
    await rateLimit(this.conn.redis, 'search', a.userId, 240, 60);
    const vis = await this.perms.visibility(a);
    const { rows } = await timeSearch(
      'quick',
      this.db.execute<{ id: string }>(
        q.q
          ? sql`
          SELECT p.id FROM pages p LEFT JOIN page_visits v ON v.page_id = p.id AND v.user_id = ${a.userId}
           WHERE p.workspace_id = ${a.workspaceId} AND p.deleted_at IS NULL AND NOT p.is_inline_db AND ${visibleClause('p', vis)}
             AND lower(p.title) LIKE likequery(lower(${q.q}))
           ORDER BY (lower(p.title) = lower(${q.q})) DESC, (p.title ILIKE ${`${likeEscape(q.q)}%`}) DESC, bigm_similarity(p.title, ${q.q}) DESC,
                    v.visited_at DESC NULLS LAST, p.updated_at DESC
           LIMIT ${q.limit}`
          : sql`
          SELECT p.id FROM page_visits v JOIN pages p ON p.id = v.page_id
           WHERE v.workspace_id = ${a.workspaceId} AND v.user_id = ${a.userId} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}
           ORDER BY v.visited_at DESC LIMIT ${q.limit}`,
      ),
    );
    const info = await this.summary(
      a,
      rows.map((r) => r.id),
    );
    return respond(QuickSearchResponse, {
      items: rows
        .filter((r) => info.has(r.id))
        .map((r) => {
          const i = info.get(r.id)!;
          return { page: i.summary, path: i.path, titleMatches: findMatches(i.summary.title, q.q) };
        }),
    });
  }

  /** SRCH-02 전체 검색 (제목·본문·댓글·DB 텍스트, 필터, 일치 구절 2개 + blockId). 1글자는 제목만 */
  @Perm('member')
  @Post()
  @HttpCode(200)
  async full(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(SearchBody)) body: z.output<typeof SearchBody>,
  ): Promise<SearchResponse> {
    await rateLimit(this.conn.redis, 'search', a.userId, 240, 60);
    const offset = body.cursor ? Number(Buffer.from(body.cursor, 'base64url').toString('utf8')) : 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000)
      throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
    const f = body.filters;
    const titleOnly = !!f.titleOnly || [...body.q].length < 2;
    const now = Date.now();
    const from =
      f.updated === 'today'
        ? new Date(new Date().setHours(0, 0, 0, 0))
        : f.updated === '7d'
          ? new Date(now - 7 * 86_400_000)
          : f.updated === '30d'
            ? new Date(now - 30 * 86_400_000)
            : typeof f.updated === 'object' && f.updated.from
              ? new Date(f.updated.from)
              : undefined;
    const to = typeof f.updated === 'object' && f.updated.to ? new Date(f.updated.to) : undefined;
    const vis = await this.perms.visibility(a);
    const res = await timeSearch(
      'full',
      this.search.query(
        {
          workspaceId: a.workspaceId,
          q: body.q,
          titleOnly,
          teamspaceIds: f.teamspaceIds,
          authorIds: f.authorIds,
          editorIds: f.editorIds,
          updatedFrom: from,
          updatedTo: to,
          kinds: f.kinds,
          verifiedOnly: f.verifiedOnly,
          limit: body.limit,
          offset,
        },
        vis,
      ),
    );
    const ids = res.hits.map((h) => h.pageId);
    const info = await this.summary(a, ids);
    const { rows: docs } = ids.length
      ? await this.db.execute<{
          page_id: string;
          body_text: string;
          block_offsets: number[];
          block_ids: string[];
          comment_text: string;
          db_text: string;
          verified: boolean;
        }>(sql`
          SELECT page_id, body_text, block_offsets, block_ids, comment_text, db_text, verified FROM search_docs WHERE workspace_id = ${a.workspaceId} AND page_id = ANY(${uuidArray(ids)})`)
      : { rows: [] };
    const byId = new Map(docs.map((d) => [d.page_id, d]));
    const refs = await this.users.load(
      a.workspaceId,
      [...info.values()].map((i) => i.updatedBy),
    );
    const items = [];
    for (const h of res.hits) {
      const i = info.get(h.pageId);
      const d = byId.get(h.pageId);
      if (!i || !d) continue;
      const snippets: SearchSnippet[] = [];
      if (!titleOnly)
        for (const [field, text] of [
          ['body', d.body_text],
          ['comment', d.comment_text],
          ['db', d.db_text],
        ] as const) {
          for (const m of findMatches(text, body.q, 2 - snippets.length)) {
            const s = snippetAt(text, m, body.q);
            snippets.push({
              field,
              blockId: field === 'body' ? blockAt(d.block_offsets, d.block_ids, m[0]) : null,
              text: s.text,
              matches: s.matches,
            });
          }
          if (snippets.length >= 2) break;
        }
      items.push({
        page: i.summary,
        path: i.path,
        titleMatches: findMatches(i.summary.title, body.q),
        snippets,
        verified: d.verified,
        verification: d.verified
          ? await loadVerification(this.db, this.users, a.workspaceId, h.pageId)
          : null,
        updatedAt: i.updatedAt,
        updatedBy: i.updatedBy ? (refs.get(i.updatedBy) ?? null) : null,
      });
    }
    const next = offset + body.limit;
    // 보안 낮음 7: 다시 확인하며 빠진 결과가 있으면 total은 근사값 (볼 수 없는 페이지 수를 드러내지 않게 뺀다)
    const dropped = res.hits.length - items.length;
    return respond(SearchResponse, {
      items,
      nextCursor: next < res.total ? Buffer.from(String(next)).toString('base64url') : null,
      total: Math.max(items.length + offset, res.total - dropped),
      totalApprox: dropped > 0,
      titleOnlyApplied: titleOnly,
    });
  }
}
