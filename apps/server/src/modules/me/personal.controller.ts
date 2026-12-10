import { Body, Controller, Get, Inject, Patch, Put, Query } from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  FavoritesResponse,
  HOME_SECTION_LIMIT,
  HomeResponse,
  MeDto,
  PutFavoritesBody,
  RecentQuery,
  RecentResponse,
  SidebarState,
  UpdateMeBody,
  type PageIcon,
  type PageKind,
  type PageSummary,
} from '@libro/shared';
import { generateNKeysBetween } from 'fractional-indexing';
import { sql, type SQL } from 'drizzle-orm';
import { iso, ms } from '../../common/db/time.js';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import {
  PermissionService,
  textArray,
  uuidArray,
  visibleClause,
  type Visibility,
} from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from '../users/user-refs.js';
import { loadMe } from './me.repo.js';

type SummaryRow = {
  id: string;
  title: string;
  icon: PageIcon | null;
  kind: PageKind;
  teamspace_id: string | null;
  ts_name: string | null;
  ts_icon: string | null;
  is_inline_db: boolean;
  parent_id: string | null;
  database_id: string | null;
  db_title?: string | null;
  db_icon?: PageIcon | null;
};
const SUMMARY_COLS = sql.raw(
  `p.id, p.title, p.icon, p.kind, p.teamspace_id, t.name AS ts_name, t.icon AS ts_icon, p.is_inline_db, p.parent_id, p.database_id`,
);

/** AUTH-04 프로필, PAGE-07 즐겨찾기·최근·홈, WS-03 사이드바 */
@Controller()
export class PersonalController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  /** 팀스페이스 이름은 볼 수 있을 때만 */
  private summary(r: SummaryRow, vis: Visibility, memberTs: Set<string>): PageSummary {
    const tsVisible =
      !!r.teamspace_id &&
      (vis.openTeamspaces.includes(r.teamspace_id) || memberTs.has(r.teamspace_id));
    return {
      id: r.id,
      title: r.title,
      icon: r.icon,
      kind: r.kind,
      teamspace: tsVisible ? { id: r.teamspace_id!, name: r.ts_name ?? '', icon: r.ts_icon } : null,
      ...(r.kind === 'row' && r.database_id && r.db_title !== undefined
        ? { database: { id: r.database_id, title: r.db_title ?? '', icon: r.db_icon ?? null } }
        : {}),
    };
  }

  /**
   * DB-01·DB-06 목록 정리: 인라인 DB는 호스트 페이지로 바꾸고(볼 수 없으면 뺌, 같은 페이지는 한 번),
   * DB 행에는 DB 이름·아이콘을 붙인다 (경로 표시)
   */
  private async normalize<T extends SummaryRow>(
    a: Actor,
    vis: Visibility,
    rows: T[],
  ): Promise<T[]> {
    const hostIds = [
      ...new Set(rows.filter((r) => r.is_inline_db && r.parent_id).map((r) => r.parent_id!)),
    ];
    const dbIds = [
      ...new Set(rows.filter((r) => r.kind === 'row' && r.database_id).map((r) => r.database_id!)),
    ];
    const hosts = new Map<string, SummaryRow>();
    if (hostIds.length) {
      const { rows: hs } = await this.db.execute<SummaryRow>(sql`
        SELECT ${SUMMARY_COLS} FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE p.workspace_id = ${a.workspaceId} AND ${this.visiblePages(a, vis)} AND p.id = ANY(${uuidArray(hostIds)})`);
      for (const h of hs) hosts.set(h.id, h);
    }
    const dbs = new Map<string, { title: string; icon: PageIcon | null }>();
    if (dbIds.length) {
      const { rows: ds } = await this.db.execute<{
        id: string;
        title: string;
        icon: PageIcon | null;
      }>(
        sql`SELECT id, title, icon FROM pages WHERE workspace_id = ${a.workspaceId} AND id = ANY(${uuidArray(dbIds)})`,
      );
      for (const d of ds) dbs.set(d.id, d);
    }
    const seen = new Set<string>();
    const out: T[] = [];
    for (const r of rows) {
      let x: T = r;
      if (r.is_inline_db) {
        const h = r.parent_id ? hosts.get(r.parent_id) : undefined;
        if (!h) continue;
        x = { ...r, ...h };
      }
      if (x.kind === 'row' && x.database_id) {
        const d = dbs.get(x.database_id);
        x = { ...x, db_title: d?.title ?? '', db_icon: d?.icon ?? null };
      }
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      out.push(x);
    }
    return out;
  }

  /** 볼 수 있는 페이지만 (권한을 잃은 페이지는 자동으로 숨긴다, PAGE-07) */
  private visiblePages = (a: Actor, vis: Visibility): SQL =>
    sql`p.workspace_id = ${a.workspaceId} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}`;

  // ── AUTH-04 ─────────────────────────────────────────────
  /** 언어·시간대만 바꾼다 (이름·부서·직함은 디렉터리 값) */
  @Perm('self')
  @Patch('me')
  async updateMe(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(UpdateMeBody)) body: UpdateMeBody,
  ): Promise<MeDto> {
    if (body.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: body.timezone });
      } catch {
        throw new DomainError('VALIDATION_FAILED', '알 수 없는 시간대입니다', {
          issues: [{ path: 'timezone', message: 'invalid' }],
        });
      }
    }
    const set: SQL[] = [sql`updated_at = now()`];
    if (body.locale !== undefined) set.push(sql`locale = ${body.locale}`);
    if (body.timezone !== undefined) set.push(sql`timezone = ${body.timezone}`);
    await this.db.execute(sql`UPDATE users SET ${sql.join(set, sql`, `)} WHERE id = ${a.userId}`);
    return respond(
      MeDto,
      (await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u)))!,
    );
  }

  // ── PAGE-07 즐겨찾기 ────────────────────────────────────
  private async favorites(a: Actor): Promise<FavoritesResponse> {
    const vis = await this.perms.visibility(a);
    const { rows } = await this.db.execute<{
      page_id: string;
      title: string;
      icon: PageIcon | null;
      kind: PageKind;
      teamspace_id: string | null;
      sort_key: string;
    }>(sql`
      SELECT f.page_id, p.title, p.icon, p.kind, p.teamspace_id, f.sort_key FROM favorites f JOIN pages p ON p.id = f.page_id
       WHERE f.workspace_id = ${a.workspaceId} AND f.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}
       ORDER BY f.sort_key COLLATE "C"`);
    return {
      items: rows.map((r) => ({
        pageId: r.page_id,
        title: r.title,
        icon: r.icon,
        kind: r.kind,
        teamspaceId: r.teamspace_id,
        sortKey: r.sort_key,
      })),
    };
  }

  @Perm('self')
  @Get('me/favorites')
  async getFavorites(@CurrentActor() a: Actor): Promise<FavoritesResponse> {
    return respond(FavoritesResponse, await this.favorites(a));
  }

  /** 전체 목록 교체 (추가·삭제·정렬). 볼 수 없는 ID는 조용히 뺀다. 볼 수 없게 된 기존 즐겨찾기는 그대로 둔다(숨김) */
  @Perm('self')
  @Put('me/favorites')
  async putFavorites(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(PutFavoritesBody)) body: PutFavoritesBody,
  ): Promise<FavoritesResponse> {
    const ws = a.workspaceId;
    const vis = await this.perms.visibility(a);
    const ids = [...new Set(body.pageIds.map((i) => i.toLowerCase()))];
    const { rows } = await this.db.execute<{ id: string }>(sql`
      SELECT p.id FROM pages p WHERE p.workspace_id = ${a.workspaceId} AND ${this.visiblePages(a, vis)} AND p.id = ANY(${uuidArray(ids)})`);
    const ok = new Set(rows.map((r) => r.id));
    const keep = ids.filter((i) => ok.has(i));
    const keys = generateNKeysBetween(null, null, keep.length);
    await this.db.transaction(async (tx) => {
      // 지금 보이는 즐겨찾기만 교체한다 (숨겨진 것은 권한이 돌아오면 다시 보인다)
      await tx.execute(sql`
        DELETE FROM favorites f USING pages p
         WHERE f.page_id = p.id AND f.workspace_id = ${ws} AND f.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}`);
      for (const [i, id] of keep.entries())
        await tx.execute(sql`INSERT INTO favorites (user_id, page_id, workspace_id, sort_key) VALUES (${a.userId}, ${id}, ${ws}, ${keys[i]!})
          ON CONFLICT (user_id, page_id) DO UPDATE SET sort_key = EXCLUDED.sort_key`);
    });
    return respond(FavoritesResponse, await this.favorites(a));
  }

  // ── PAGE-07 최근·홈 ─────────────────────────────────────
  private async recentRows(a: Actor, vis: Visibility, limit: number) {
    const { rows } = await this.db.execute<SummaryRow & { visited_at: Date }>(sql`
      SELECT ${SUMMARY_COLS}, v.visited_at FROM page_visits v JOIN pages p ON p.id = v.page_id
        LEFT JOIN teamspaces t ON t.id = p.teamspace_id
       WHERE v.workspace_id = ${a.workspaceId} AND v.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}
       ORDER BY v.visited_at DESC LIMIT ${limit * 2}`);
    return (await this.normalize(a, vis, rows)).slice(0, limit);
  }

  @Perm('self')
  @Get('me/recent')
  async recent(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(RecentQuery)) q: z.output<typeof RecentQuery>,
  ): Promise<RecentResponse> {
    const vis = await this.perms.visibility(a);
    const member = new Set(vis.memberTeamspaces);
    const rows = await this.recentRows(a, vis, q.limit);
    return respond(RecentResponse, {
      items: rows.map((r) => ({
        page: this.summary(r, vis, member),
        visitedAt: iso(r.visited_at),
      })),
    });
  }

  /** PAGE-07 홈: 최근 방문, 내가 최근 편집, 나를 멘션, 검토 기한이 다가오는 내 페이지 (각 12개) */
  @Perm('self')
  @Get('home')
  async home(@CurrentActor() a: Actor): Promise<HomeResponse> {
    const ws = a.workspaceId;
    const vis = await this.perms.visibility(a);
    const member = new Set(vis.memberTeamspaces);
    const n = HOME_SECTION_LIMIT;
    const [visits, edited, mentions, reviews] = await Promise.all([
      this.recentRows(a, vis, n),
      this.db.execute<SummaryRow & { updated_at: Date }>(sql`
        SELECT ${SUMMARY_COLS}, p.updated_at FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE p.workspace_id = ${a.workspaceId} AND ${this.visiblePages(a, vis)} AND p.updated_by = ${a.userId} AND p.kind <> 'row'
         ORDER BY p.updated_at DESC LIMIT ${n * 2}`),
      this.db.execute<
        SummaryRow & { first_mentioned_at: Date; mentioned_by: string | null; block_id: string }
      >(sql`
        SELECT DISTINCT ON (p.id) ${SUMMARY_COLS}, m.first_mentioned_at, m.mentioned_by, m.block_id
          FROM page_mentions m JOIN pages p ON p.id = m.page_id LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE m.workspace_id = ${ws} AND m.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}
         ORDER BY p.id, m.first_mentioned_at DESC`),
      this.db.execute<SummaryRow & { expires_at: Date }>(sql`
        SELECT ${SUMMARY_COLS}, v.expires_at FROM page_verifications v JOIN pages p ON p.id = v.page_id
          LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE v.workspace_id = ${ws} AND (v.verifier_id = ${a.userId} OR p.created_by = ${a.userId})
           AND v.expires_at IS NOT NULL AND v.expires_at < now() + interval '14 days' AND ${this.visiblePages(a, vis)}
         ORDER BY v.expires_at LIMIT ${n}`),
    ]);
    const mentionRows = (
      await this.normalize(
        a,
        vis,
        mentions.rows.sort((x, y) => ms(y.first_mentioned_at) - ms(x.first_mentioned_at)),
      )
    ).slice(0, n);
    const editedRows = (await this.normalize(a, vis, edited.rows)).slice(0, n);
    const reviewRows = await this.normalize(a, vis, reviews.rows);
    const refs = await this.users.load(
      ws,
      mentionRows.map((m) => m.mentioned_by),
    );
    return respond(HomeResponse, {
      recentVisits: visits.map((r) => ({
        page: this.summary(r, vis, member),
        visitedAt: iso(r.visited_at),
      })),
      recentlyEdited: editedRows.map((r) => ({
        page: this.summary(r, vis, member),
        editedAt: iso(r.updated_at),
      })),
      mentions: mentionRows.map((r) => ({
        page: this.summary(r, vis, member),
        mentionedAt: iso(r.first_mentioned_at),
        mentionedBy: refs.get(r.mentioned_by ?? '') ?? null,
        blockId: r.block_id,
      })),
      reviewsDue: reviewRows.map((r) => ({
        page: this.summary(r, vis, member),
        expiresAt: iso(r.expires_at),
        status: (new Date(r.expires_at).getTime() < Date.now() ? 'expired' : 'due_soon') as
          'expired' | 'due_soon',
      })),
    });
  }

  // ── WS-03 사이드바 순서·숨김 ────────────────────────────
  private async sidebar(a: Actor): Promise<SidebarState> {
    const { rows } = await this.db.execute<{
      teamspace_order: string[];
      hidden_teamspaces: string[];
    }>(sql`
      SELECT teamspace_order, hidden_teamspaces FROM user_tree_state WHERE user_id = ${a.userId} AND workspace_id = ${a.workspaceId}`);
    return {
      teamspaceOrder: rows[0]?.teamspace_order ?? [],
      hiddenTeamspaces: rows[0]?.hidden_teamspaces ?? [],
    };
  }

  @Perm('self')
  @Get('me/sidebar')
  async getSidebar(@CurrentActor() a: Actor): Promise<SidebarState> {
    return respond(SidebarState, await this.sidebar(a));
  }

  /** 볼 수 있는 팀스페이스 ID만 남긴다 */
  @Perm('self')
  @Put('me/sidebar')
  async putSidebar(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(SidebarState)) body: SidebarState,
  ): Promise<SidebarState> {
    const vis = await this.perms.visibility(a);
    const ok = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
    const order = [...new Set(body.teamspaceOrder.map((i) => i.toLowerCase()))].filter((i) =>
      ok.has(i),
    );
    const hidden = [...new Set(body.hiddenTeamspaces.map((i) => i.toLowerCase()))].filter((i) =>
      ok.has(i),
    );
    await this.db.execute(sql`
      INSERT INTO user_tree_state (user_id, workspace_id, teamspace_order, hidden_teamspaces)
      VALUES (${a.userId}, ${a.workspaceId}, ${textArray(order)}, ${uuidArray(hidden)})
      ON CONFLICT (user_id, workspace_id) DO UPDATE SET teamspace_order = EXCLUDED.teamspace_order,
        hidden_teamspaces = EXCLUDED.hidden_teamspaces, updated_at = now()`);
    return respond(SidebarState, await this.sidebar(a));
  }
}
