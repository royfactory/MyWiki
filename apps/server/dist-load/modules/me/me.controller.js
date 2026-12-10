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
import { Controller, Get, Inject } from '@nestjs/common';
import { BootstrapResponse, MeDto } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, SIGNER } from '../../common/infra/tokens.js';
import { workspaceLogoUrl } from '../admin/logo.js';
import { PermissionService, uuidArray, visibleClause, } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { loadMe, loadWorkspace } from './me.repo.js';
import { UserRefs } from '../users/user-refs.js';
let MeController = class MeController {
    db;
    perms;
    users;
    signer;
    constructor(db, perms, users, signer) {
        this.db = db;
        this.perms = perms;
        this.users = users;
        this.signer = signer;
    }
    /** AUTH-04 나 */
    async me(a) {
        const me = await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u));
        if (!me)
            throw new DomainError('UNAUTHENTICATED');
        return respond(MeDto, me);
    }
    /** 04 §9.3 부트스트랩: 나, 워크스페이스, 내 팀스페이스, 즐겨찾기, 안 읽은 알림 수, 이벤트 커서 */
    async bootstrap(a) {
        const ws = a.workspaceId;
        const [me, workspace, vis, subj] = await Promise.all([
            loadMe(this.db, ws, a.userId, (u) => this.users.avatarUrl(u)),
            loadWorkspace(this.db, ws, (id, key) => workspaceLogoUrl(this.signer, id, key)),
            this.perms.visibility(a),
            this.perms.subjects(a),
        ]);
        if (!me || !workspace)
            throw new DomainError('UNAUTHENTICATED');
        // 볼 수 있는 팀스페이스: 공개 전부 + 멤버인 비공개 (WS-02). 사용자 순서(user_tree_state)가 있으면 따른다
        const memberIds = Object.keys(subj.teamspaces);
        const { rows: ts } = await this.db.execute(sql `
      SELECT t.id, t.name, t.icon, t.visibility, t.archived_at IS NOT NULL AS archived,
             (t.id = ANY(COALESCE(s.hidden_teamspaces, '{}'::uuid[]))) AS hidden,
             array_position(s.teamspace_order, t.id::text) AS ord
        FROM teamspaces t
        LEFT JOIN user_tree_state s ON s.user_id = ${a.userId} AND s.workspace_id = ${ws}
       WHERE t.workspace_id = ${ws} AND t.deleted_at IS NULL AND t.archived_at IS NULL
         AND (t.visibility = 'open' OR t.id = ANY(${uuidArray(memberIds)}))
       ORDER BY ord NULLS LAST, (t.id = ANY(${uuidArray(memberIds)})) DESC, t.name`);
        const { rows: favs } = await this.db.execute(sql `
      SELECT f.page_id, p.title, p.icon, f.sort_key FROM favorites f JOIN pages p ON p.id = f.page_id
       WHERE f.workspace_id = ${ws} AND f.user_id = ${a.userId} AND p.workspace_id = ${ws} AND p.deleted_at IS NULL
         AND ${visibleClause('p', vis)}
       ORDER BY f.sort_key`);
        const { rows: counts } = await this.db.execute(sql `
      SELECT (SELECT count(*)::int FROM notifications WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL) AS unread,
             (SELECT seq FROM workspace_event_counters WHERE workspace_id = ${ws}) AS seq`);
        return respond(BootstrapResponse, {
            me,
            workspace,
            teamspaces: ts.map((t, i) => ({
                id: t.id,
                name: t.name,
                icon: t.icon,
                visibility: t.visibility,
                myRole: subj.teamspaces[t.id] ?? null,
                sortKey: `a${String(i).padStart(4, '0')}`,
                archived: t.archived,
                hidden: t.hidden,
            })),
            favorites: favs.map((f) => ({
                pageId: f.page_id,
                title: f.title,
                icon: f.icon,
                sortKey: f.sort_key,
            })),
            unreadNotifications: counts[0]?.unread ?? 0,
            eventCursor: Number(counts[0]?.seq ?? 0),
        });
    }
};
__decorate([
    Perm('self'),
    Get('me'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], MeController.prototype, "me", null);
__decorate([
    Perm('self'),
    Get('bootstrap'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], MeController.prototype, "bootstrap", null);
MeController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __param(3, Inject(SIGNER)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs, Function])
], MeController);
export { MeController };
//# sourceMappingURL=me.controller.js.map