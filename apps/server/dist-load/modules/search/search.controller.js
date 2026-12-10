var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { QuickSearchQuery, QuickSearchResponse, SearchBody, SearchResponse, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB, SEARCH } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray, visibleClause, } from '../../common/permission/permission.service.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getPage } from '../pages/page.repo.js';
import { PagesService } from '../pages/pages.service.js';
import { UserRefs } from '../users/user-refs.js';
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** 대소문자 무시 일치 위치 (최대 n개) */
export function findMatches(text, q, n = 20) {
    const out = [];
    if (!q)
        return out;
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
function snippetAt(text, m, q) {
    const start = Math.max(0, m[0] - CONTEXT);
    const end = Math.min(text.length, m[1] + CONTEXT);
    const piece = text.slice(start, end);
    return { text: piece, matches: findMatches(piece, q, 5), start };
}
/** body_text 오프셋 → blockId (block_offsets[i] ≤ pos 인 가장 큰 i) */
function blockAt(offsets, blockIds, pos) {
    let idx = -1;
    for (let i = 0; i < offsets.length; i++)
        if (offsets[i] <= pos)
            idx = i;
    return idx >= 0 ? blockIds[idx] || null : null;
}
/** SRCH-01~03 (04 §8.4) */
let SearchController = class SearchController {
    db;
    search;
    perms;
    pages;
    users;
    conn;
    constructor(db, search, perms, pages, users, conn) {
        this.db = db;
        this.search = search;
        this.perms = perms;
        this.pages = pages;
        this.users = users;
        this.conn = conn;
    }
    async summary(a, ids) {
        const vis = await this.perms.visibility(a);
        const seeTs = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
        const out = new Map();
        const memo = new Map();
        for (const id of ids) {
            const row = await getPage(this.db, a.workspaceId, id);
            // SRCH-03 색인에서 걸러진 뒤 can()으로 한 번 더
            if (!row || row.deleted_at || !(await this.perms.pageRole(a, id, memo)))
                continue;
            const bc = await this.pages.breadcrumb(a, row);
            const ts = row.teamspace_id && seeTs.has(row.teamspace_id) && bc.root.type === 'teamspace'
                ? { id: bc.root.id, name: bc.root.name, icon: bc.root.icon }
                : null;
            out.set(id, {
                summary: { id, title: row.title, icon: row.icon, kind: row.kind, teamspace: ts },
                path: bc.items.slice(0, -1),
                updatedAt: iso(row.updated_at),
                updatedBy: row.updated_by,
            });
        }
        return out;
    }
    /** SRCH-01 제목 검색: 제목 일치도 → 최근 방문 → 최근 수정. q가 비면 최근 방문 10개 */
    async quick(a, q) {
        await rateLimit(this.conn.redis, 'search', a.userId, 240, 60);
        const vis = await this.perms.visibility(a);
        const { rows } = await this.db.execute(q.q
            ? sql `
          SELECT p.id FROM pages p LEFT JOIN page_visits v ON v.page_id = p.id AND v.user_id = ${a.userId}
           WHERE p.workspace_id = ${a.workspaceId} AND p.deleted_at IS NULL AND NOT p.is_inline_db AND ${visibleClause('p', vis)}
             AND p.title ILIKE ${`%${likeEscape(q.q)}%`}
           ORDER BY (lower(p.title) = lower(${q.q})) DESC, (p.title ILIKE ${`${likeEscape(q.q)}%`}) DESC, bigm_similarity(p.title, ${q.q}) DESC,
                    v.visited_at DESC NULLS LAST, p.updated_at DESC
           LIMIT ${q.limit}`
            : sql `
          SELECT p.id FROM page_visits v JOIN pages p ON p.id = v.page_id
           WHERE v.workspace_id = ${a.workspaceId} AND v.user_id = ${a.userId} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}
           ORDER BY v.visited_at DESC LIMIT ${q.limit}`);
        const info = await this.summary(a, rows.map((r) => r.id));
        return respond(QuickSearchResponse, {
            items: rows
                .filter((r) => info.has(r.id))
                .map((r) => {
                const i = info.get(r.id);
                return { page: i.summary, path: i.path, titleMatches: findMatches(i.summary.title, q.q) };
            }),
        });
    }
    /** SRCH-02 전체 검색 (제목·본문·댓글·DB 텍스트, 필터, 일치 구절 2개 + blockId). 1글자는 제목만 */
    async full(a, body) {
        await rateLimit(this.conn.redis, 'search', a.userId, 240, 60);
        const offset = body.cursor ? Number(Buffer.from(body.cursor, 'base64url').toString('utf8')) : 0;
        if (!Number.isInteger(offset) || offset < 0 || offset > 1000)
            throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
        const f = body.filters;
        const titleOnly = !!f.titleOnly || [...body.q].length < 2;
        const now = Date.now();
        const from = f.updated === 'today'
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
        const res = await this.search.query({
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
        }, vis);
        const ids = res.hits.map((h) => h.pageId);
        const info = await this.summary(a, ids);
        const { rows: docs } = ids.length
            ? await this.db.execute(sql `
          SELECT page_id, body_text, block_offsets, block_ids, comment_text, db_text, verified FROM search_docs WHERE page_id = ANY(${uuidArray(ids)})`)
            : { rows: [] };
        const byId = new Map(docs.map((d) => [d.page_id, d]));
        const refs = await this.users.load(a.workspaceId, [...info.values()].map((i) => i.updatedBy));
        const items = [];
        for (const h of res.hits) {
            const i = info.get(h.pageId);
            const d = byId.get(h.pageId);
            if (!i || !d)
                continue;
            const snippets = [];
            if (!titleOnly)
                for (const [field, text] of [
                    ['body', d.body_text],
                    ['comment', d.comment_text],
                    ['db', d.db_text],
                ]) {
                    for (const m of findMatches(text, body.q, 2 - snippets.length)) {
                        const s = snippetAt(text, m, body.q);
                        snippets.push({
                            field,
                            blockId: field === 'body' ? blockAt(d.block_offsets, d.block_ids, m[0]) : null,
                            text: s.text,
                            matches: s.matches,
                        });
                    }
                    if (snippets.length >= 2)
                        break;
                }
            items.push({
                page: i.summary,
                path: i.path,
                titleMatches: findMatches(i.summary.title, body.q),
                snippets,
                verified: d.verified,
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
};
__decorate([
    Perm('member'),
    Get('quick'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(QuickSearchQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], SearchController.prototype, "quick", null);
__decorate([
    Perm('member'),
    Post(),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(SearchBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], SearchController.prototype, "full", null);
SearchController = __decorate([
    Controller('search'),
    __param(0, Inject(DB)),
    __param(1, Inject(SEARCH)),
    __param(2, Inject(PermissionService)),
    __param(3, Inject(PagesService)),
    __param(4, Inject(UserRefs)),
    __param(5, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, Object, PermissionService,
        PagesService,
        UserRefs, Object])
], SearchController);
export { SearchController };
//# sourceMappingURL=search.controller.js.map