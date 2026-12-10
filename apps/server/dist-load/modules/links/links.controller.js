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
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, } from '@nestjs/common';
import { BacklinksResponse, MentionSuggestQuery, MentionSuggestResponse, ResolvePagesBody, ResolvePagesResponse, splitText, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { PermissionService, visibleClause } from '../../common/permission/permission.service.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { resolvePages } from '../../common/permission/resolve-pages.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getPage } from '../pages/page.repo.js';
import { PagesService } from '../pages/pages.service.js';
import { UserRefs } from '../users/user-refs.js';
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** 사용자 시간대 기준 날짜 (YYYY-MM-DD) */
function dayIn(tz, offsetDays) {
    const d = new Date(Date.now() + offsetDays * 86_400_000);
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(d);
    }
    catch {
        return d.toISOString().slice(0, 10);
    }
}
/** LINK-03 날짜 후보: 오늘·내일·어제(ko/en) 또는 YYYY-MM-DD */
export function dateSuggestions(q, tz) {
    const v = q.trim().toLowerCase();
    const words = [
        ['today', 0, ['오늘', 'today']],
        ['tomorrow', 1, ['내일', 'tomorrow']],
        ['yesterday', -1, ['어제', 'yesterday']],
    ];
    if (!v)
        return words.slice(0, 2).map(([kind, off]) => ({ kind, date: dayIn(tz, off) }));
    const out = words
        .filter(([, , w]) => w.some((x) => x.startsWith(v)))
        .map(([kind, off]) => ({ kind, date: dayIn(tz, off) }));
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (m) {
        const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
        if (d.toISOString().slice(0, 10) === v)
            out.push({ kind: 'date', date: v });
    }
    return out;
}
/** LINK-01~04 멘션 자동완성, 백링크, NOTI-02 팔로우 */
let LinksController = class LinksController {
    db;
    perms;
    users;
    pages;
    conn;
    constructor(db, perms, users, pages, conn) {
        this.db = db;
        this.perms = perms;
        this.users = users;
        this.pages = pages;
        this.conn = conn;
    }
    /** 사람은 이름·영문 이름·부서·이메일, 최근 함께 일한 사람(내가 본 페이지의 편집자·내가 멘션한 사람) 우선 */
    async suggest(a, q) {
        await rateLimit(this.conn.redis, 'mention-suggest', a.userId, 240, 60);
        const ws = a.workspaceId;
        if (q.pageId && !(await this.perms.pageRole(a, q.pageId)))
            throw new DomainError('NOT_FOUND');
        const pat = `%${likeEscape(q.q)}%`;
        const prefix = `${likeEscape(q.q)}%`;
        const match = q.q
            ? sql `AND (u.name ILIKE ${pat} OR u.name_en ILIKE ${pat} OR u.department ILIKE ${pat} OR u.email::text ILIKE ${pat})`
            : sql ``;
        const { rows: users } = await this.db.execute(sql `
      WITH recent AS (
        SELECT p.updated_by AS uid, max(v.visited_at) AS at FROM page_visits v JOIN pages p ON p.id = v.page_id
         WHERE v.user_id = ${a.userId} AND v.workspace_id = ${ws} AND p.updated_by IS NOT NULL GROUP BY 1
        UNION ALL
        SELECT m.user_id, max(m.first_mentioned_at) FROM page_mentions m
         WHERE m.mentioned_by = ${a.userId} AND m.workspace_id = ${ws} GROUP BY 1)
      SELECT u.id, u.name, u.department, u.avatar_key, u.avatar_version
        FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
       WHERE u.deactivated_at IS NULL AND m.deactivated_at IS NULL ${match}
       ORDER BY (SELECT max(at) FROM recent r WHERE r.uid = u.id) DESC NULLS LAST,
                (u.name ILIKE ${prefix}) DESC, u.name, u.id
       LIMIT ${q.limit}`);
        const outUsers = [];
        for (const u of users)
            outUsers.push({
                id: u.id,
                name: u.name,
                department: u.department,
                avatarUrl: this.users.avatarUrl({
                    id: u.id,
                    avatarKey: u.avatar_key,
                    avatarVersion: u.avatar_version,
                }),
                canView: q.pageId
                    ? !!(await this.perms.pageRole({ userId: u.id, workspaceId: ws }, q.pageId))
                    : null,
            });
        const vis = await this.perms.visibility(a);
        const seeTs = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
        const { rows: pages } = await this.db.execute(sql `
      SELECT p.id, p.title, p.icon, p.kind, p.teamspace_id, t.name AS ts_name, t.icon AS ts_icon
        FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
        LEFT JOIN page_visits v ON v.page_id = p.id AND v.user_id = ${a.userId}
       WHERE p.workspace_id = ${ws} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}
         ${q.q ? sql `AND p.title ILIKE ${pat}` : sql ``}
         ${q.pageId ? sql `AND p.id <> ${q.pageId}` : sql ``}
       ORDER BY v.visited_at DESC NULLS LAST, p.updated_at DESC LIMIT ${q.limit}`);
        const { rows: me } = await this.db.execute(sql `SELECT timezone FROM users WHERE id = ${a.userId}`);
        // M2 보안 확인: 목록 필터 뒤 단일 판정(can)으로 한 번 더 (경계·휴지통 차이)
        const memo = new Map();
        const okPages = [];
        for (const p of pages)
            if (await this.perms.pageRole(a, p.id, memo))
                okPages.push(p);
        return respond(MentionSuggestResponse, {
            users: outUsers,
            pages: okPages.map((p) => ({
                id: p.id,
                title: p.title,
                icon: p.icon,
                kind: p.kind,
                teamspace: p.teamspace_id && seeTs.has(p.teamspace_id)
                    ? { id: p.teamspace_id, name: p.ts_name ?? '', icon: p.ts_icon }
                    : null,
            })),
            dates: dateSuggestions(q.q, me[0]?.timezone ?? 'Asia/Seoul'),
        });
    }
    /** LINK-04 백링크: 볼 수 있는 페이지만 목록·개수에, 언급 구절 최대 3개 */
    async backlinks(a, id) {
        const ws = a.workspaceId;
        const vis = await this.perms.visibility(a);
        const { rows } = await this.db.execute(sql `
      SELECT l.source_page_id, array_agg(DISTINCT l.block_id) AS block_ids, d.text_content
        FROM page_links l JOIN pages p ON p.id = l.source_page_id
        LEFT JOIN page_documents d ON d.page_id = p.id
       WHERE l.workspace_id = ${ws} AND l.target_page_id = ${id} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}
       GROUP BY l.source_page_id, d.text_content
       ORDER BY max(p.updated_at) DESC LIMIT 200`);
        const items = [];
        for (const r of rows) {
            const row = await getPage(this.db, ws, r.source_page_id);
            // 목록 필터 뒤 단일 판정으로 한 번 더 (휴지통·경계 차이)
            if (!row || !(await this.perms.pageRole(a, row.id)))
                continue;
            const bc = await this.pages.breadcrumb(a, row);
            const split = splitText(r.text_content ?? '');
            const lines = split.bodyText.split('\n');
            const snippets = r.block_ids
                .map((b) => ({ blockId: b, text: (lines[split.blockIds.indexOf(b)] ?? '').slice(0, 200) }))
                .filter((s) => s.text)
                .slice(0, 3);
            items.push({
                page: {
                    id: row.id,
                    title: row.title,
                    icon: row.icon,
                    kind: row.kind,
                    teamspace: bc.root.type === 'teamspace'
                        ? { id: bc.root.id, name: bc.root.name, icon: bc.root.icon }
                        : null,
                },
                path: bc.items.slice(0, -1),
                snippets,
            });
        }
        return respond(BacklinksResponse, { items, total: items.length });
    }
    /** NOTI-02 직접 팔로우 */
    async follow(a, id) {
        await this.db.execute(sql `
      INSERT INTO page_followers (page_id, user_id, workspace_id, reason, muted) VALUES (${id}, ${a.userId}, ${a.workspaceId}, 'manual', false)
      ON CONFLICT (page_id, user_id) DO UPDATE SET muted = false, reason = 'manual'`);
        return { following: true };
    }
    /** 해제: muted로 남겨 다시 자동 팔로우되지 않게 한다 */
    async unfollow(a, id) {
        await this.db.execute(sql `
      INSERT INTO page_followers (page_id, user_id, workspace_id, reason, muted) VALUES (${id}, ${a.userId}, ${a.workspaceId}, 'manual', true)
      ON CONFLICT (page_id, user_id) DO UPDATE SET muted = true`);
        return { following: false };
    }
    /**
     * LINK-01·VER-04 링크·멘션 대상 해석. 없음·영구 삭제·권한 없음은 모두 inaccessible (존재를 드러내지 않는다).
     * 휴지통 페이지는 휴지통과 무관한 역할로 볼 수 있던 사람에게만 trashed
     */
    async resolve(a, body) {
        const items = await resolvePages(this.db, this.perms, a, body.ids);
        return respond(ResolvePagesResponse, { items });
    }
};
__decorate([
    Perm('member'),
    Get('mentions/suggest'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(MentionSuggestQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], LinksController.prototype, "suggest", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get('pages/:id/backlinks'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], LinksController.prototype, "backlinks", null);
__decorate([
    Perm('page.follow', { page: 'params.id' }),
    Put('pages/:id/follow'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], LinksController.prototype, "follow", null);
__decorate([
    Perm('page.follow', { page: 'params.id' }),
    Delete('pages/:id/follow'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], LinksController.prototype, "unfollow", null);
__decorate([
    Perm('member'),
    Post('pages/resolve'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(ResolvePagesBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], LinksController.prototype, "resolve", null);
LinksController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __param(3, Inject(PagesService)),
    __param(4, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs,
        PagesService, Object])
], LinksController);
export { LinksController };
//# sourceMappingURL=links.controller.js.map