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
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, } from '@nestjs/common';
import { AdminTeamspaceListQuery, AdminTeamspaceListResponse, AdminTeamspaceResponse, UpdateAdminTeamspaceBody, WithSeq, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { iso, isoOrNull } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getTeamspace } from '../teamspaces/teamspace.repo.js';
import { TeamspacesService } from '../teamspaces/teamspaces.service.js';
import { UserRefs } from '../users/user-refs.js';
import { decodeCursor, encodeCursor, likeEscape } from './cursor.js';
/**
 * ADM-02 팀스페이스 관리. 비공개 포함 목록(⁵ 이름·소유자·멤버 수만), 소유자 지정·보관·삭제,
 * D-ADM01 비공개 내용을 보려면 자기를 멤버로 추가(감사 로그)
 */
let AdminTeamspacesController = class AdminTeamspacesController {
    db;
    conn;
    perms;
    teamspaces;
    users;
    constructor(db, conn, perms, teamspaces, users) {
        this.db = db;
        this.conn = conn;
        this.perms = perms;
        this.teamspaces = teamspaces;
        this.users = users;
    }
    async rows(a, where, limit) {
        const { rows } = await this.db.execute(sql `
      SELECT t.id, t.name, t.icon, t.visibility, t.archived_at, t.created_at, lower(t.name) AS sort_name,
             ARRAY(SELECT tm.subject_id FROM teamspace_members tm
                    WHERE tm.teamspace_id = t.id AND tm.subject_type = 'user' AND tm.role = 'owner' ORDER BY tm.added_at)::text[] AS owner_ids,
             (SELECT count(*)::int FROM (
                SELECT tm.subject_id FROM teamspace_members tm WHERE tm.teamspace_id = t.id AND tm.subject_type = 'user'
                UNION
                SELECT gm.user_id FROM teamspace_members tm JOIN group_members gm ON gm.group_id = tm.subject_id
                 WHERE tm.teamspace_id = t.id AND tm.subject_type = 'group') x) AS member_count
        FROM teamspaces t
       WHERE t.workspace_id = ${a.workspaceId} AND t.deleted_at IS NULL AND ${where}
       ORDER BY lower(t.name), t.id LIMIT ${limit}`);
        return rows;
    }
    async dtos(a, rows) {
        const subj = await this.perms.subjects(a);
        const refs = await this.users.load(a.workspaceId, rows.flatMap((r) => r.owner_ids));
        return rows.map((r) => ({
            id: r.id,
            name: r.name,
            icon: r.icon,
            visibility: r.visibility,
            archivedAt: isoOrNull(r.archived_at),
            createdAt: iso(r.created_at),
            owners: r.owner_ids.map((id) => refs.get(id)).filter((u) => !!u),
            memberCount: r.member_count,
            isMember: !!subj.teamspaces[r.id],
        }));
    }
    async one(a, id) {
        const [r] = await this.rows(a, sql `t.id = ${id}`, 1);
        if (!r)
            throw new DomainError('NOT_FOUND');
        return (await this.dtos(a, [r]))[0];
    }
    async exists(a, id) {
        if (!(await getTeamspace(this.db, a.workspaceId, id)))
            throw new DomainError('NOT_FOUND');
    }
    limit(a) {
        return rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
    }
    async list(a, q) {
        const conds = [sql `TRUE`];
        if (q.q)
            conds.push(sql `t.name ILIKE ${`%${likeEscape(q.q)}%`}`);
        if (q.archived === 'active')
            conds.push(sql `t.archived_at IS NULL`);
        if (q.archived === 'archived')
            conds.push(sql `t.archived_at IS NOT NULL`);
        const cur = decodeCursor(q.cursor, 2);
        if (cur)
            conds.push(sql `(lower(t.name), t.id) > (${cur[0]}, ${cur[1]}::uuid)`);
        const rows = await this.rows(a, sql.join(conds, sql ` AND `), q.limit + 1);
        const page = rows.slice(0, q.limit);
        const last = page.at(-1);
        return respond(AdminTeamspaceListResponse, {
            items: await this.dtos(a, page),
            nextCursor: rows.length > q.limit && last ? encodeCursor([last.sort_name, last.id]) : null,
        });
    }
    async update(a, id, body) {
        await this.limit(a);
        await this.exists(a, id);
        let seq = null;
        if (body.ownerUserId)
            seq = (await this.teamspaces.assignOwner(a, id, body.ownerUserId)).seq;
        if (body.archived !== undefined)
            seq = (await this.teamspaces.setArchived(a, id, body.archived)).seq ?? seq;
        return respond(AdminTeamspaceResponse, { teamspace: await this.one(a, id), seq });
    }
    async remove(a, id) {
        await this.limit(a);
        await this.exists(a, id);
        return respond(WithSeq, await this.teamspaces.remove(a, id));
    }
    /** D-ADM01 관리자가 자기를 멤버로 추가 (공개·비공개 모두, 감사 로그 teamspace.admin_joined) */
    async joinAsAdmin(a, id) {
        await this.limit(a);
        await this.exists(a, id);
        const { seq } = await this.teamspaces.adminJoin(a, id);
        return respond(AdminTeamspaceResponse, { teamspace: await this.one(a, id), seq });
    }
};
__decorate([
    Perm('workspace.manage'),
    Get(),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(AdminTeamspaceListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AdminTeamspacesController.prototype, "list", null);
__decorate([
    Perm('workspace.manage'),
    Patch(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateAdminTeamspaceBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AdminTeamspacesController.prototype, "update", null);
__decorate([
    Perm('workspace.manage'),
    Delete(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], AdminTeamspacesController.prototype, "remove", null);
__decorate([
    Perm('workspace.manage'),
    Post(':id/join-as-admin'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], AdminTeamspacesController.prototype, "joinAsAdmin", null);
AdminTeamspacesController = __decorate([
    Controller('admin/teamspaces'),
    __param(0, Inject(DB)),
    __param(1, Inject(CONNECTIONS)),
    __param(2, Inject(PermissionService)),
    __param(3, Inject(TeamspacesService)),
    __param(4, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, Object, PermissionService,
        TeamspacesService,
        UserRefs])
], AdminTeamspacesController);
export { AdminTeamspacesController };
//# sourceMappingURL=admin-teamspaces.controller.js.map