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
import { Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Query, } from '@nestjs/common';
import { CreateGroupBody, GroupDetailDto, GroupListQuery, GroupListResponse, GroupMembersBody, UpdateGroupBody, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { audit } from '../../common/audit.js';
import { iso } from '../../common/db/time.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from '../../common/db/pg-error.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from '../users/user-refs.js';
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** WS-04 그룹. 목록·조회는 멤버 누구나(공유 대화상자), 관리는 관리자 */
let GroupsController = class GroupsController {
    db;
    perms;
    users;
    constructor(db, perms, users) {
        this.db = db;
        this.perms = perms;
        this.users = users;
    }
    async rows(ws, where = sql ``, db = this.db) {
        const { rows } = await db.execute(sql `
      SELECT g.id, g.name, g.external_id, g.created_at,
             (SELECT count(*)::int FROM group_members gm JOIN users u ON u.id = gm.user_id JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = g.workspace_id WHERE gm.group_id = g.id AND u.deactivated_at IS NULL AND wm.deactivated_at IS NULL) AS n
        FROM groups g WHERE g.workspace_id = ${ws} ${where} ORDER BY lower(g.name)`);
        return rows.map((g) => ({
            id: g.id,
            name: g.name,
            externalId: g.external_id,
            memberCount: g.n,
            createdAt: iso(g.created_at),
        }));
    }
    async detail(a, id) {
        const [g] = await this.rows(a.workspaceId, sql `AND g.id = ${id}`);
        if (!g)
            throw new DomainError('NOT_FOUND');
        const { rows } = await this.db.execute(sql `
      SELECT u.id, u.name, u.email, u.department, u.avatar_key, u.avatar_version FROM group_members gm JOIN users u ON u.id = gm.user_id
        JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = ${a.workspaceId}
       WHERE gm.group_id = ${id} AND u.deactivated_at IS NULL AND wm.deactivated_at IS NULL ORDER BY u.name`);
        return {
            ...g,
            members: rows.map((u) => ({
                id: u.id,
                name: u.name,
                email: u.email,
                department: u.department,
                avatarUrl: this.users.avatarUrl({
                    id: u.id,
                    avatarKey: u.avatar_key,
                    avatarVersion: u.avatar_version,
                }),
            })),
        };
    }
    async list(a, q) {
        const where = q.q ? sql `AND g.name ILIKE ${`%${likeEscape(q.q)}%`}` : sql ``;
        return respond(GroupListResponse, { items: await this.rows(a.workspaceId, where) });
    }
    async get(a, id) {
        return respond(GroupDetailDto, await this.detail(a, id));
    }
    /** 대상은 이 워크스페이스의 활성 멤버만 */
    async assertUsers(ws, ids) {
        if (!ids.length)
            return;
        const { rows } = await this.db.execute(sql `
      SELECT u.id FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
       WHERE u.id = ANY(${uuidArray(ids)}) AND u.deactivated_at IS NULL AND m.deactivated_at IS NULL`);
        if (rows.length !== new Set(ids).size)
            throw new DomainError('VALIDATION_FAILED', '추가할 수 없는 사용자가 있습니다');
    }
    /** WS-04 그룹 멤버가 바뀌면 그 그룹을 통한 유효 권한도 즉시 바뀐다 (에포크 + collab 재평가) */
    async changed(a, userIds) {
        await this.perms.changed(a.workspaceId, userIds.length ? { userIds } : { scope: 'workspace' });
    }
    async create(a, body) {
        const ws = a.workspaceId;
        await this.assertUsers(ws, body.userIds);
        const id = uuidv7();
        try {
            await this.db.transaction(async (tx) => {
                await tx.execute(sql `INSERT INTO groups (id, workspace_id, name) VALUES (${id}, ${ws}, ${body.name})`);
                for (const u of new Set(body.userIds))
                    await tx.execute(sql `INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${u})`);
                await audit(tx, {
                    workspaceId: ws,
                    actorId: a.userId,
                    action: 'group.created',
                    targetType: 'group',
                    targetId: id,
                    data: { name: body.name, members: body.userIds.length },
                });
            });
        }
        catch (err) {
            if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
                throw new DomainError('GROUP_NAME_TAKEN');
            throw err;
        }
        await this.changed(a, body.userIds);
        return respond(GroupDetailDto, await this.detail(a, id));
    }
    async update(a, id, body) {
        try {
            const { rows } = await this.db.execute(sql `UPDATE groups SET name = ${body.name} WHERE workspace_id = ${a.workspaceId} AND id = ${id} RETURNING id`);
            if (!rows.length)
                throw new DomainError('NOT_FOUND');
        }
        catch (err) {
            if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
                throw new DomainError('GROUP_NAME_TAKEN');
            throw err;
        }
        await audit(this.db, {
            workspaceId: a.workspaceId,
            actorId: a.userId,
            action: 'group.renamed',
            targetType: 'group',
            targetId: id,
            data: { name: body.name },
        });
        return respond(GroupDetailDto, await this.detail(a, id));
    }
    /** 삭제하면 그 그룹을 대상으로 한 팀스페이스 멤버십·페이지 부여도 지운다 */
    async remove(a, id) {
        const ws = a.workspaceId;
        const g = await this.detail(a, id);
        await this.db.transaction(async (tx) => {
            await tx.execute(sql `DELETE FROM teamspace_members WHERE subject_type = 'group' AND subject_id = ${id}`);
            await tx.execute(sql `DELETE FROM page_grants WHERE workspace_id = ${ws} AND subject_type = 'group' AND subject_id = ${id}`);
            await tx.execute(sql `DELETE FROM groups WHERE workspace_id = ${ws} AND id = ${id}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'group.deleted',
                targetType: 'group',
                targetId: id,
                data: { name: g.name },
            });
        });
        await this.changed(a, []);
        return { deleted: true };
    }
    async addMembers(a, id, body) {
        await this.detail(a, id);
        await this.assertUsers(a.workspaceId, body.userIds);
        for (const u of new Set(body.userIds))
            await this.db.execute(sql `INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${u}) ON CONFLICT DO NOTHING`);
        await audit(this.db, {
            workspaceId: a.workspaceId,
            actorId: a.userId,
            action: 'group.members_added',
            targetType: 'group',
            targetId: id,
            data: { userIds: body.userIds },
        });
        await this.changed(a, body.userIds);
        return respond(GroupDetailDto, await this.detail(a, id));
    }
    async removeMembers(a, id, body) {
        await this.detail(a, id);
        await this.db.execute(sql `DELETE FROM group_members WHERE group_id = ${id} AND user_id = ANY(${uuidArray(body.userIds)})`);
        await audit(this.db, {
            workspaceId: a.workspaceId,
            actorId: a.userId,
            action: 'group.members_removed',
            targetType: 'group',
            targetId: id,
            data: { userIds: body.userIds },
        });
        await this.changed(a, body.userIds);
        return respond(GroupDetailDto, await this.detail(a, id));
    }
};
__decorate([
    Perm('member'),
    Get(),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(GroupListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "list", null);
__decorate([
    Perm('member'),
    Get(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "get", null);
__decorate([
    Perm('workspace.manage'),
    WriteLimit('group-write'),
    Post(),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateGroupBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "create", null);
__decorate([
    Perm('workspace.manage'),
    WriteLimit('group-write'),
    Patch(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateGroupBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "update", null);
__decorate([
    Perm('workspace.manage'),
    WriteLimit('group-write'),
    Delete(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "remove", null);
__decorate([
    Perm('workspace.manage'),
    WriteLimit('group-write'),
    Post(':id/members'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(GroupMembersBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "addMembers", null);
__decorate([
    Perm('workspace.manage'),
    WriteLimit('group-write'),
    Delete(':id/members'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(GroupMembersBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], GroupsController.prototype, "removeMembers", null);
GroupsController = __decorate([
    Controller('groups'),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs])
], GroupsController);
export { GroupsController };
//# sourceMappingURL=groups.controller.js.map