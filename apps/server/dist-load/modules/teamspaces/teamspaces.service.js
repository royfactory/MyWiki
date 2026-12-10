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
import { Inject, Injectable } from '@nestjs/common';
import { WorkspaceSettings, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull } from '../../common/db/time.js';
import { uuidv7 } from 'uuidv7';
import { audit } from '../../common/audit.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from '../../common/db/pg-error.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { UserRefs } from '../users/user-refs.js';
import { getTeamspace, teamspaceAccess, teamspaceSummary, teamspaceUserIds, } from './teamspace.repo.js';
/** WS-02 · WS-03 팀스페이스 */
let TeamspacesService = class TeamspacesService {
    db;
    perms;
    publisher;
    users;
    constructor(db, perms, publisher, users) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.users = users;
    }
    async settings(ws) {
        const { rows } = await this.db.execute(sql `SELECT settings FROM workspaces WHERE id = ${ws}`);
        return WorkspaceSettings.parse(rows[0]?.settings ?? {});
    }
    async access(actor, id) {
        return teamspaceAccess(this.db, this.perms, actor, id, {
            teamspaceCreation: (await this.settings(actor.workspaceId)).teamspaceCreation,
        });
    }
    async toDto(actor, acc) {
        const t = acc.row;
        const [count, createdBy] = await Promise.all([
            teamspaceUserIds(this.db, actor.workspaceId, t.id),
            this.users.one(actor.workspaceId, t.created_by),
        ]);
        return {
            id: t.id,
            name: t.name,
            icon: t.icon,
            description: t.description,
            visibility: t.visibility,
            memberRole: t.member_role,
            nonmemberRole: t.nonmember_role,
            archivedAt: isoOrNull(t.archived_at),
            createdAt: iso(t.created_at),
            createdBy,
            myRole: acc.myRole,
            memberCount: count.length,
            allowedActions: acc.allowedActions,
        };
    }
    async dto(actor, id) {
        return this.toDto(actor, await this.access(actor, id));
    }
    /** 볼 수 있는 팀스페이스: 공개 전부 + 멤버인 비공개 (관리자도 비공개 목록은 관리 화면 ADM-02에서) */
    async list(actor, archived) {
        const subj = await this.perms.subjects(actor);
        const { rows } = await this.db.execute(sql `
      SELECT id FROM teamspaces WHERE workspace_id = ${actor.workspaceId} AND deleted_at IS NULL
         AND (visibility = 'open' OR id = ANY(${`{${Object.keys(subj.teamspaces).join(',')}}`}::uuid[]))
         AND ${archived ? sql `archived_at IS NOT NULL` : sql `archived_at IS NULL`}
       ORDER BY lower(name)`);
        return Promise.all(rows.map((r) => this.dto(actor, r.id)));
    }
    emitUpdated(ev, ws, t, userIds, extra = {}) {
        ev.emit(ws, 'teamspace.updated', { kind: 'teamspace', teamspaceId: t.id, userIds }, { teamspaceId: t.id, teamspace: teamspaceSummary(t), ...extra });
    }
    nameTaken(err) {
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
            throw new DomainError('TEAMSPACE_NAME_TAKEN');
        throw err;
    }
    /** WS-02 생성: 만든 사람이 소유자 */
    async create(actor, body) {
        const ws = actor.workspaceId;
        const id = uuidv7();
        try {
            const { events } = await this.publisher.run(async (tx, ev) => {
                await tx.execute(sql `
          INSERT INTO teamspaces (id, workspace_id, name, icon, description, visibility, member_role, nonmember_role, created_by)
          VALUES (${id}, ${ws}, ${body.name}, ${body.icon ?? null}, ${body.description ?? null}, ${body.visibility},
                  ${body.memberRole}, ${body.nonmemberRole}, ${actor.userId})`);
                await tx.execute(sql `INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
          VALUES (${id}, 'user', ${actor.userId}, 'owner', ${actor.userId})`);
                const t = (await getTeamspace(tx, ws, id));
                ev.emit(ws, 'teamspace.created', { kind: 'teamspace', teamspaceId: id, userIds: [actor.userId] }, { teamspaceId: id, teamspace: teamspaceSummary(t) });
                await audit(tx, {
                    workspaceId: ws,
                    actorId: actor.userId,
                    action: 'teamspace.created',
                    targetType: 'teamspace',
                    targetId: id,
                    data: { name: body.name, visibility: body.visibility },
                });
            });
            await this.perms.changed(ws, { userIds: [actor.userId] });
            return { teamspace: await this.dto(actor, id), seq: events[0]?.seq ?? null };
        }
        catch (err) {
            this.nameTaken(err);
        }
    }
    async update(actor, id, body) {
        const ws = actor.workspaceId;
        try {
            const { events } = await this.publisher.run(async (tx, ev) => {
                const set = [];
                if (body.name !== undefined)
                    set.push(sql `name = ${body.name}`);
                if (body.icon !== undefined)
                    set.push(sql `icon = ${body.icon}`);
                if (body.description !== undefined)
                    set.push(sql `description = ${body.description}`);
                if (body.visibility !== undefined)
                    set.push(sql `visibility = ${body.visibility}`);
                if (body.memberRole !== undefined)
                    set.push(sql `member_role = ${body.memberRole}`);
                if (body.nonmemberRole !== undefined)
                    set.push(sql `nonmember_role = ${body.nonmemberRole}`);
                await tx.execute(sql `UPDATE teamspaces SET ${sql.join(set, sql `, `)} WHERE workspace_id = ${ws} AND id = ${id} AND deleted_at IS NULL`);
                const t = (await getTeamspace(tx, ws, id));
                this.emitUpdated(ev, ws, t, await teamspaceUserIds(tx, ws, id));
                if (body.visibility || body.memberRole || body.nonmemberRole)
                    await audit(tx, {
                        workspaceId: ws,
                        actorId: actor.userId,
                        action: 'teamspace.settings_changed',
                        targetType: 'teamspace',
                        targetId: id,
                        data: body,
                    });
            });
            // 기본 권한·공개 범위는 팀스페이스 전체에 영향 (COL-07 범위 재평가)
            await this.perms.changed(ws, { scope: 'workspace' });
            return { teamspace: await this.dto(actor, id), seq: events[0]?.seq ?? null };
        }
        catch (err) {
            this.nameTaken(err);
        }
    }
    /** WS-02 보관: 사이드바에서 사라지고 읽기 전용 (03 §20 규칙 6) */
    async setArchived(actor, id, archived) {
        const ws = actor.workspaceId;
        const { events } = await this.publisher.run(async (tx, ev) => {
            await tx.execute(sql `UPDATE teamspaces SET archived_at = ${archived ? sql `COALESCE(archived_at, now())` : sql `NULL`}
                            WHERE workspace_id = ${ws} AND id = ${id} AND deleted_at IS NULL`);
            const t = (await getTeamspace(tx, ws, id));
            this.emitUpdated(ev, ws, t, await teamspaceUserIds(tx, ws, id));
            await audit(tx, {
                workspaceId: ws,
                actorId: actor.userId,
                action: archived ? 'teamspace.archived' : 'teamspace.unarchived',
                targetType: 'teamspace',
                targetId: id,
            });
        });
        await this.perms.changed(ws, { scope: 'workspace' });
        return { teamspace: await this.dto(actor, id), seq: events[0]?.seq ?? null };
    }
    /** 삭제 (소프트, deleted_at). 페이지는 볼 수 없게 된다 */
    async remove(actor, id) {
        const ws = actor.workspaceId;
        const t = (await getTeamspace(this.db, ws, id));
        const users = await teamspaceUserIds(this.db, ws, id);
        const { events } = await this.publisher.run(async (tx, ev) => {
            this.emitUpdated(ev, ws, t, users, { deleted: true });
            await tx.execute(sql `UPDATE teamspaces SET deleted_at = now() WHERE workspace_id = ${ws} AND id = ${id}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: actor.userId,
                action: 'teamspace.deleted',
                targetType: 'teamspace',
                targetId: id,
                data: { name: t.name },
            });
        });
        await this.perms.changed(ws, { scope: 'workspace' });
        return { seq: events[0]?.seq ?? null };
    }
    // ── 멤버 (WS-03) ─────────────────────────────────────────
    async members(actor, id) {
        const acc = await this.access(actor, id);
        return this.memberList(this.db, actor, acc.row.id);
    }
    async memberList(db, actor, id) {
        const ws = actor.workspaceId;
        const { rows: users } = await db.execute(sql `
      SELECT u.id, u.name, u.email, u.department, u.avatar_key, u.avatar_version, tm.role, tm.added_at
        FROM teamspace_members tm JOIN users u ON u.id = tm.subject_id
       WHERE tm.teamspace_id = ${id} AND tm.subject_type = 'user' ORDER BY tm.role DESC, u.name`);
        const { rows: groups } = await db.execute(sql `
      SELECT g.id, g.name, (SELECT count(*)::int FROM group_members gm WHERE gm.group_id = g.id) AS n, tm.added_at
        FROM teamspace_members tm JOIN groups g ON g.id = tm.subject_id AND g.workspace_id = ${ws}
       WHERE tm.teamspace_id = ${id} AND tm.subject_type = 'group' ORDER BY g.name`);
        return [
            ...users.map((u) => ({
                subjectType: 'user',
                subjectId: u.id,
                role: u.role,
                name: u.name,
                email: u.email,
                department: u.department,
                avatarUrl: this.users.avatarUrl({
                    id: u.id,
                    avatarKey: u.avatar_key,
                    avatarVersion: u.avatar_version,
                }),
                addedAt: iso(u.added_at),
            })),
            ...groups.map((g) => ({
                subjectType: 'group',
                subjectId: g.id,
                role: 'member',
                name: g.name,
                memberCount: g.n,
                addedAt: iso(g.added_at),
            })),
        ];
    }
    async userOwners(db, id) {
        const { rows } = await db.execute(sql `
      SELECT subject_id FROM teamspace_members WHERE teamspace_id = ${id} AND subject_type = 'user' AND role = 'owner'`);
        return rows.map((r) => r.subject_id);
    }
    /** 멤버 변경 공통: 쓰기 → 마지막 소유자 확인 → 이벤트(영향받은 사람 포함) → 감사 로그 → 권한 재평가 */
    async mutateMembers(actor, id, action, fn) {
        const ws = actor.workspaceId;
        const before = await teamspaceUserIds(this.db, ws, id);
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            const r = await fn(tx);
            if ((await this.userOwners(tx, id)).length === 0)
                throw new DomainError('TEAMSPACE_LAST_OWNER');
            const after = await teamspaceUserIds(tx, ws, id);
            const affected = [
                ...new Set([
                    ...r.affectedUsers,
                    ...before.filter((u) => !after.includes(u)),
                    ...after.filter((u) => !before.includes(u)),
                ]),
            ];
            const t = (await getTeamspace(tx, ws, id));
            ev.emit(ws, 'teamspace.member_changed', { kind: 'teamspace', teamspaceId: id, userIds: affected }, { teamspaceId: id, teamspace: teamspaceSummary(t), userIds: affected });
            await audit(tx, {
                workspaceId: ws,
                actorId: actor.userId,
                action,
                targetType: 'teamspace',
                targetId: id,
                data: r.data,
            });
            return { affected, items: await this.memberList(tx, actor, id) };
        });
        // COL-07 빠진·들어온 사람의 열린 편집 세션 재평가
        await this.perms.changed(ws, { userIds: result.affected });
        return { items: result.items, seq: events[0]?.seq ?? null };
    }
    async addMembers(actor, id, body) {
        const ws = actor.workspaceId;
        const userIds = body.members.filter((m) => m.subjectType === 'user').map((m) => m.subjectId);
        const groupIds = body.members.filter((m) => m.subjectType === 'group').map((m) => m.subjectId);
        // 대상은 이 워크스페이스의 활성 사용자·그룹만
        const okUsers = new Set((await this.db.execute(sql `SELECT u.id FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
          WHERE u.id = ANY(${`{${userIds.join(',')}}`}::uuid[]) AND u.deactivated_at IS NULL AND m.deactivated_at IS NULL`)).rows.map((r) => r.id));
        const okGroups = new Set((await this.db.execute(sql `SELECT id FROM groups WHERE workspace_id = ${ws} AND id = ANY(${`{${groupIds.join(',')}}`}::uuid[])`)).rows.map((r) => r.id));
        const bad = body.members.filter((m) => !(m.subjectType === 'user' ? okUsers : okGroups).has(m.subjectId));
        if (bad.length)
            throw new DomainError('VALIDATION_FAILED', '추가할 수 없는 대상이 있습니다', {
                subjectIds: bad.map((b) => b.subjectId),
            });
        const acc = await this.access(actor, id);
        const adminSelfJoin = acc.row.visibility === 'closed' && !acc.myRole && userIds.includes(actor.userId);
        return this.mutateMembers(actor, id, adminSelfJoin ? 'teamspace.admin_joined' : 'teamspace.members_added', async (tx) => {
            for (const m of body.members)
                await tx.execute(sql `
          INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
          VALUES (${id}, ${m.subjectType}, ${m.subjectId}, ${m.role}, ${actor.userId})
          ON CONFLICT (teamspace_id, subject_type, subject_id) DO UPDATE SET role = EXCLUDED.role`);
            return { affectedUsers: userIds, data: { members: body.members } };
        });
    }
    async updateMember(actor, id, subjectId, role) {
        return this.mutateMembers(actor, id, 'teamspace.member_role_changed', async (tx) => {
            const { rows } = await tx.execute(sql `
        SELECT subject_type FROM teamspace_members WHERE teamspace_id = ${id} AND subject_id = ${subjectId}`);
            if (!rows[0])
                throw new DomainError('NOT_FOUND');
            if (rows[0].subject_type === 'group' && role === 'owner')
                throw new DomainError('VALIDATION_FAILED', '그룹은 소유자가 될 수 없습니다');
            await tx.execute(sql `UPDATE teamspace_members SET role = ${role} WHERE teamspace_id = ${id} AND subject_id = ${subjectId}`);
            return {
                affectedUsers: rows[0].subject_type === 'user' ? [subjectId] : [],
                data: { subjectId, role },
            };
        });
    }
    async removeMember(actor, id, subjectId) {
        return this.mutateMembers(actor, id, 'teamspace.member_removed', async (tx) => {
            const { rows } = await tx.execute(sql `
        DELETE FROM teamspace_members WHERE teamspace_id = ${id} AND subject_id = ${subjectId} RETURNING subject_type`);
            if (!rows[0])
                throw new DomainError('NOT_FOUND');
            return {
                affectedUsers: rows[0].subject_type === 'user' ? [subjectId] : [],
                data: { subjectId },
            };
        });
    }
    /** ADM-02 관리자가 소유자 지정 (멤버가 아니면 추가). 대상은 활성 멤버만 */
    async assignOwner(actor, id, userId) {
        const ws = actor.workspaceId;
        const { rows } = await this.db.execute(sql `
      SELECT 1 FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
       WHERE u.id = ${userId} AND u.deactivated_at IS NULL AND m.deactivated_at IS NULL`);
        if (!rows.length)
            throw new DomainError('VALIDATION_FAILED', '소유자로 지정할 수 없는 사용자입니다');
        const r = await this.mutateMembers(actor, id, 'teamspace.owner_assigned', async (tx) => {
            await tx.execute(sql `
        INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
        VALUES (${id}, 'user', ${userId}, 'owner', ${actor.userId})
        ON CONFLICT (teamspace_id, subject_type, subject_id) DO UPDATE SET role = 'owner'`);
            return { affectedUsers: [userId], data: { userId } };
        });
        return { seq: r.seq };
    }
    /**
     * ADM-02 · D-ADM01 관리자가 자기를 멤버로 추가 (비공개 내용을 보려면 필수). 항상 감사 로그 teamspace.admin_joined.
     * 이미 직접 멤버면 그대로
     */
    async adminJoin(actor, id) {
        const r = await this.mutateMembers(actor, id, 'teamspace.admin_joined', async (tx) => {
            const { rows } = await tx.execute(sql `
        INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
        VALUES (${id}, 'user', ${actor.userId}, 'member', ${actor.userId}) ON CONFLICT DO NOTHING RETURNING 1`);
            return { affectedUsers: [actor.userId], data: { added: rows.length > 0 } };
        });
        return { seq: r.seq };
    }
    /** WS-03 공개 팀스페이스 직접 참여 */
    async join(actor, id) {
        const acc = await this.access(actor, id);
        if (acc.row.visibility !== 'open')
            throw new DomainError('TEAMSPACE_NOT_JOINABLE');
        if (acc.row.archived_at)
            throw new DomainError('TEAMSPACE_ARCHIVED');
        const r = await this.mutateMembers(actor, id, 'teamspace.joined', async (tx) => {
            await tx.execute(sql `INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role, added_by)
        VALUES (${id}, 'user', ${actor.userId}, 'member', ${actor.userId}) ON CONFLICT DO NOTHING`);
            return { affectedUsers: [actor.userId], data: {} };
        });
        return { teamspace: await this.dto(actor, id), seq: r.seq };
    }
    /** WS-03 나가기 (직접 멤버십만. 그룹 경유 멤버십은 그대로) — 마지막 소유자는 409 */
    async leave(actor, id) {
        await this.access(actor, id);
        const r = await this.mutateMembers(actor, id, 'teamspace.left', async (tx) => {
            const { rows } = await tx.execute(sql `DELETE FROM teamspace_members WHERE teamspace_id = ${id} AND subject_type = 'user' AND subject_id = ${actor.userId} RETURNING 1`);
            if (!rows.length)
                throw new DomainError('VALIDATION_FAILED', '직접 참여한 팀스페이스가 아닙니다');
            return { affectedUsers: [actor.userId], data: {} };
        });
        // 나간 뒤 비공개면 더 이상 보이지 않는다
        try {
            return { teamspace: await this.dto(actor, id), seq: r.seq };
        }
        catch (err) {
            if (err instanceof DomainError && err.code === 'NOT_FOUND') {
                const t = (await getTeamspace(this.db, actor.workspaceId, id));
                return {
                    teamspace: {
                        id: t.id,
                        name: t.name,
                        icon: t.icon,
                        description: null,
                        visibility: t.visibility,
                        memberRole: t.member_role,
                        nonmemberRole: t.nonmember_role,
                        archivedAt: isoOrNull(t.archived_at),
                        createdAt: iso(t.created_at),
                        createdBy: null,
                        myRole: null,
                        memberCount: 0,
                        allowedActions: [],
                    },
                    seq: r.seq,
                };
            }
            throw err;
        }
    }
};
TeamspacesService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        UserRefs])
], TeamspacesService);
export { TeamspacesService };
//# sourceMappingURL=teamspaces.service.js.map