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
import { Body, Controller, Get, Inject, Patch, Put, Query } from '@nestjs/common';
import { FavoritesResponse, HOME_SECTION_LIMIT, HomeResponse, MeDto, PutFavoritesBody, RecentQuery, RecentResponse, SidebarState, UpdateMeBody, } from '@libro/shared';
import { generateNKeysBetween } from 'fractional-indexing';
import { sql } from 'drizzle-orm';
import { iso, ms } from '../../common/db/time.js';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, textArray, uuidArray, visibleClause, } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from '../users/user-refs.js';
import { loadMe } from './me.repo.js';
const SUMMARY_COLS = sql.raw(`p.id, p.title, p.icon, p.kind, p.teamspace_id, t.name AS ts_name, t.icon AS ts_icon`);
/** AUTH-04 프로필, PAGE-07 즐겨찾기·최근·홈, WS-03 사이드바 */
let PersonalController = class PersonalController {
    db;
    perms;
    users;
    constructor(db, perms, users) {
        this.db = db;
        this.perms = perms;
        this.users = users;
    }
    /** 팀스페이스 이름은 볼 수 있을 때만 */
    summary(r, vis, memberTs) {
        const tsVisible = !!r.teamspace_id &&
            (vis.openTeamspaces.includes(r.teamspace_id) || memberTs.has(r.teamspace_id));
        return {
            id: r.id,
            title: r.title,
            icon: r.icon,
            kind: r.kind,
            teamspace: tsVisible ? { id: r.teamspace_id, name: r.ts_name ?? '', icon: r.ts_icon } : null,
        };
    }
    /** 볼 수 있는 페이지만 (권한을 잃은 페이지는 자동으로 숨긴다, PAGE-07) */
    visiblePages = (a, vis) => sql `p.workspace_id = ${a.workspaceId} AND p.deleted_at IS NULL AND ${visibleClause('p', vis)}`;
    // ── AUTH-04 ─────────────────────────────────────────────
    /** 언어·시간대만 바꾼다 (이름·부서·직함은 디렉터리 값) */
    async updateMe(a, body) {
        if (body.timezone !== undefined) {
            try {
                new Intl.DateTimeFormat('en', { timeZone: body.timezone });
            }
            catch {
                throw new DomainError('VALIDATION_FAILED', '알 수 없는 시간대입니다', {
                    issues: [{ path: 'timezone', message: 'invalid' }],
                });
            }
        }
        const set = [sql `updated_at = now()`];
        if (body.locale !== undefined)
            set.push(sql `locale = ${body.locale}`);
        if (body.timezone !== undefined)
            set.push(sql `timezone = ${body.timezone}`);
        await this.db.execute(sql `UPDATE users SET ${sql.join(set, sql `, `)} WHERE id = ${a.userId}`);
        return respond(MeDto, (await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u))));
    }
    // ── PAGE-07 즐겨찾기 ────────────────────────────────────
    async favorites(a) {
        const vis = await this.perms.visibility(a);
        const { rows } = await this.db.execute(sql `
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
    async getFavorites(a) {
        return respond(FavoritesResponse, await this.favorites(a));
    }
    /** 전체 목록 교체 (추가·삭제·정렬). 볼 수 없는 ID는 조용히 뺀다. 볼 수 없게 된 기존 즐겨찾기는 그대로 둔다(숨김) */
    async putFavorites(a, body) {
        const ws = a.workspaceId;
        const vis = await this.perms.visibility(a);
        const ids = [...new Set(body.pageIds.map((i) => i.toLowerCase()))];
        const { rows } = await this.db.execute(sql `
      SELECT p.id FROM pages p WHERE ${this.visiblePages(a, vis)} AND p.id = ANY(${uuidArray(ids)})`);
        const ok = new Set(rows.map((r) => r.id));
        const keep = ids.filter((i) => ok.has(i));
        const keys = generateNKeysBetween(null, null, keep.length);
        await this.db.transaction(async (tx) => {
            // 지금 보이는 즐겨찾기만 교체한다 (숨겨진 것은 권한이 돌아오면 다시 보인다)
            await tx.execute(sql `
        DELETE FROM favorites f USING pages p
         WHERE f.page_id = p.id AND f.workspace_id = ${ws} AND f.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}`);
            for (const [i, id] of keep.entries())
                await tx.execute(sql `INSERT INTO favorites (user_id, page_id, workspace_id, sort_key) VALUES (${a.userId}, ${id}, ${ws}, ${keys[i]})
          ON CONFLICT (user_id, page_id) DO UPDATE SET sort_key = EXCLUDED.sort_key`);
        });
        return respond(FavoritesResponse, await this.favorites(a));
    }
    // ── PAGE-07 최근·홈 ─────────────────────────────────────
    async recentRows(a, vis, limit) {
        const { rows } = await this.db.execute(sql `
      SELECT ${SUMMARY_COLS}, v.visited_at FROM page_visits v JOIN pages p ON p.id = v.page_id
        LEFT JOIN teamspaces t ON t.id = p.teamspace_id
       WHERE v.workspace_id = ${a.workspaceId} AND v.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}
       ORDER BY v.visited_at DESC LIMIT ${limit}`);
        return rows;
    }
    async recent(a, q) {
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
    async home(a) {
        const ws = a.workspaceId;
        const vis = await this.perms.visibility(a);
        const member = new Set(vis.memberTeamspaces);
        const n = HOME_SECTION_LIMIT;
        const [visits, edited, mentions, reviews] = await Promise.all([
            this.recentRows(a, vis, n),
            this.db.execute(sql `
        SELECT ${SUMMARY_COLS}, p.updated_at FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE ${this.visiblePages(a, vis)} AND p.updated_by = ${a.userId} AND p.kind <> 'row'
         ORDER BY p.updated_at DESC LIMIT ${n}`),
            this.db.execute(sql `
        SELECT DISTINCT ON (p.id) ${SUMMARY_COLS}, m.first_mentioned_at, m.mentioned_by, m.block_id
          FROM page_mentions m JOIN pages p ON p.id = m.page_id LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE m.workspace_id = ${ws} AND m.user_id = ${a.userId} AND ${this.visiblePages(a, vis)}
         ORDER BY p.id, m.first_mentioned_at DESC`),
            this.db.execute(sql `
        SELECT ${SUMMARY_COLS}, v.expires_at FROM page_verifications v JOIN pages p ON p.id = v.page_id
          LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE v.workspace_id = ${ws} AND (v.verifier_id = ${a.userId} OR p.created_by = ${a.userId})
           AND v.expires_at IS NOT NULL AND v.expires_at < now() + interval '14 days' AND ${this.visiblePages(a, vis)}
         ORDER BY v.expires_at LIMIT ${n}`),
        ]);
        const mentionRows = mentions.rows
            .sort((x, y) => ms(y.first_mentioned_at) - ms(x.first_mentioned_at))
            .slice(0, n);
        const refs = await this.users.load(ws, mentionRows.map((m) => m.mentioned_by));
        return respond(HomeResponse, {
            recentVisits: visits.map((r) => ({
                page: this.summary(r, vis, member),
                visitedAt: iso(r.visited_at),
            })),
            recentlyEdited: edited.rows.map((r) => ({
                page: this.summary(r, vis, member),
                editedAt: iso(r.updated_at),
            })),
            mentions: mentionRows.map((r) => ({
                page: this.summary(r, vis, member),
                mentionedAt: iso(r.first_mentioned_at),
                mentionedBy: refs.get(r.mentioned_by ?? '') ?? null,
                blockId: r.block_id,
            })),
            reviewsDue: reviews.rows.map((r) => ({
                page: this.summary(r, vis, member),
                expiresAt: iso(r.expires_at),
            })),
        });
    }
    // ── WS-03 사이드바 순서·숨김 ────────────────────────────
    async sidebar(a) {
        const { rows } = await this.db.execute(sql `
      SELECT teamspace_order, hidden_teamspaces FROM user_tree_state WHERE user_id = ${a.userId} AND workspace_id = ${a.workspaceId}`);
        return {
            teamspaceOrder: rows[0]?.teamspace_order ?? [],
            hiddenTeamspaces: rows[0]?.hidden_teamspaces ?? [],
        };
    }
    async getSidebar(a) {
        return respond(SidebarState, await this.sidebar(a));
    }
    /** 볼 수 있는 팀스페이스 ID만 남긴다 */
    async putSidebar(a, body) {
        const vis = await this.perms.visibility(a);
        const ok = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
        const order = [...new Set(body.teamspaceOrder.map((i) => i.toLowerCase()))].filter((i) => ok.has(i));
        const hidden = [...new Set(body.hiddenTeamspaces.map((i) => i.toLowerCase()))].filter((i) => ok.has(i));
        await this.db.execute(sql `
      INSERT INTO user_tree_state (user_id, workspace_id, teamspace_order, hidden_teamspaces)
      VALUES (${a.userId}, ${a.workspaceId}, ${textArray(order)}, ${uuidArray(hidden)})
      ON CONFLICT (user_id, workspace_id) DO UPDATE SET teamspace_order = EXCLUDED.teamspace_order,
        hidden_teamspaces = EXCLUDED.hidden_teamspaces, updated_at = now()`);
        return respond(SidebarState, await this.sidebar(a));
    }
};
__decorate([
    Perm('self'),
    Patch('me'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(UpdateMeBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "updateMe", null);
__decorate([
    Perm('self'),
    Get('me/favorites'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "getFavorites", null);
__decorate([
    Perm('self'),
    Put('me/favorites'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(PutFavoritesBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "putFavorites", null);
__decorate([
    Perm('self'),
    Get('me/recent'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(RecentQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "recent", null);
__decorate([
    Perm('self'),
    Get('home'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "home", null);
__decorate([
    Perm('self'),
    Get('me/sidebar'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "getSidebar", null);
__decorate([
    Perm('self'),
    Put('me/sidebar'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(SidebarState))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], PersonalController.prototype, "putSidebar", null);
PersonalController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs])
], PersonalController);
export { PersonalController };
//# sourceMappingURL=personal.controller.js.map