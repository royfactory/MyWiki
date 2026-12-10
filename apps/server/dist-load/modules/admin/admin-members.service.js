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
import { sql } from 'drizzle-orm';
import { generateKeyBetween } from 'fractional-indexing';
import { SessionService } from '../../common/auth/session.service.js';
import { audit } from '../../common/audit.js';
import { iso, isoOrNull } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { rewriteSubtree } from '../pages/tree-ops.js';
import { UserRefs } from '../users/user-refs.js';
import { decodeCursor, encodeCursor, likeEscape } from './cursor.js';
/** ADM-01 멤버 관리 (역할·비활성화·개인 공간 넘기기·소유권 이전) */
let AdminMembersService = class AdminMembersService {
    db;
    perms;
    publisher;
    sessions;
    users;
    constructor(db, perms, publisher, sessions, users) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.sessions = sessions;
        this.users = users;
    }
    async rows(db, ws, where, limit) {
        const { rows } = await db.execute(sql `
      SELECT u.id, u.name, u.email, u.department, u.title, u.avatar_key, u.avatar_version, m.role, m.joined_at,
             COALESCE(m.deactivated_at, u.deactivated_at) AS deactivated_at, u.entra_oid IS NOT NULL AS sso,
             lower(u.name) AS sort_name,
             (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at,
             (SELECT count(*)::int FROM pages p WHERE p.workspace_id = ${ws} AND p.teamspace_id IS NULL
                 AND p.owner_user_id = u.id AND p.deleted_at IS NULL AND p.kind <> 'row') AS private_pages
        FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ${ws} AND ${where}
       ORDER BY lower(u.name), u.id LIMIT ${limit}`);
        return rows;
    }
    dto(r) {
        return {
            id: r.id,
            name: r.name,
            email: r.email,
            department: r.department,
            title: r.title,
            avatarUrl: this.users.avatarUrl({
                id: r.id,
                avatarKey: r.avatar_key,
                avatarVersion: r.avatar_version,
            }),
            role: r.role,
            active: !r.deactivated_at,
            deactivatedAt: isoOrNull(r.deactivated_at),
            lastSeenAt: isoOrNull(r.last_seen_at),
            joinedAt: iso(r.joined_at),
            privatePageCount: r.private_pages,
            sso: r.sso,
        };
    }
    async one(ws, userId, db = this.db) {
        const [r] = await this.rows(db, ws, sql `u.id = ${userId}`, 1);
        if (!r)
            throw new DomainError('NOT_FOUND');
        return this.dto(r);
    }
    async list(a, q) {
        const ws = a.workspaceId;
        const conds = [sql `TRUE`];
        if (q.q) {
            const pat = `%${likeEscape(q.q)}%`;
            conds.push(sql `(u.name ILIKE ${pat} OR u.name_en ILIKE ${pat} OR u.email::text ILIKE ${pat})`);
        }
        if (q.role)
            conds.push(sql `m.role = ${q.role}`);
        if (q.department)
            conds.push(sql `u.department = ${q.department}`);
        if (q.status === 'active')
            conds.push(sql `m.deactivated_at IS NULL AND u.deactivated_at IS NULL`);
        if (q.status === 'deactivated')
            conds.push(sql `(m.deactivated_at IS NOT NULL OR u.deactivated_at IS NOT NULL)`);
        const cur = decodeCursor(q.cursor, 2);
        if (cur)
            conds.push(sql `(lower(u.name), u.id) > (${cur[0]}, ${cur[1]}::uuid)`);
        const rows = await this.rows(this.db, ws, sql.join(conds, sql ` AND `), q.limit + 1);
        const more = rows.length > q.limit;
        const page = rows.slice(0, q.limit);
        const last = page.at(-1);
        const { rows: deps } = await this.db.execute(sql `
      SELECT DISTINCT u.department FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ${ws} AND u.department IS NOT NULL ORDER BY u.department`);
        return {
            items: page.map((r) => this.dto(r)),
            nextCursor: more && last ? encodeCursor([last.sort_name, last.id]) : null,
            departments: deps.map((d) => d.department),
        };
    }
    /** 대상 멤버 (이 워크스페이스, 비활성 포함). 없으면 404 */
    async target(ws, userId) {
        const { rows } = await this.db.execute(sql `
      SELECT m.role, (m.deactivated_at IS NULL AND u.deactivated_at IS NULL) AS active
        FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ${ws} AND m.user_id = ${userId}`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        return rows[0];
    }
    async assertActiveMember(ws, userId) {
        const t = await this.target(ws, userId).catch(() => null);
        if (!t?.active)
            throw new DomainError('VALIDATION_FAILED', '활성 멤버가 아닙니다');
        return t;
    }
    /**
     * PATCH /admin/members/:id. 순서: 검증 → (트랜잭션) 역할·상태 + 감사 로그 → 커밋 →
     * 비활성화면 모든 세션 폐기(연결 종료) → 권한 에포크·collab 재평가
     */
    async update(a, userId, body) {
        const ws = a.workspaceId;
        if (userId === a.userId)
            throw new DomainError('ADMIN_SELF_CHANGE');
        const t = await this.target(ws, userId);
        const isOwner = a.workspaceRole === 'owner';
        const roleChange = body.role !== undefined && body.role !== t.role;
        const activeChange = body.active !== undefined && body.active !== t.active;
        if (body.role !== undefined) {
            if (t.role === 'owner')
                throw new DomainError('WORKSPACE_LAST_OWNER');
            // 03 §19.2 관리자 지정·해제는 소유자만
            if (!isOwner)
                throw new DomainError('FORBIDDEN');
        }
        if (activeChange) {
            if (t.role === 'owner')
                throw new DomainError('WORKSPACE_LAST_OWNER');
            if (t.role === 'admin' && !isOwner)
                throw new DomainError('FORBIDDEN');
        }
        if (roleChange || activeChange)
            await this.db.transaction(async (tx) => {
                if (roleChange) {
                    await tx.execute(sql `UPDATE workspace_members SET role = ${body.role} WHERE workspace_id = ${ws} AND user_id = ${userId}`);
                    await audit(tx, {
                        workspaceId: ws,
                        actorId: a.userId,
                        action: 'member.role_changed',
                        targetType: 'user',
                        targetId: userId,
                        data: { from: t.role, to: body.role },
                    });
                }
                if (activeChange) {
                    await tx.execute(sql `
            UPDATE workspace_members SET deactivated_at = ${body.active ? sql `NULL` : sql `now()`}
             WHERE workspace_id = ${ws} AND user_id = ${userId}`);
                    await audit(tx, {
                        workspaceId: ws,
                        actorId: a.userId,
                        action: body.active ? 'member.reactivated' : 'member.deactivated',
                        targetType: 'user',
                        targetId: userId,
                    });
                }
            });
        if (activeChange && body.active === false)
            await this.sessions.revokeAllForUser(userId, 'deactivated');
        if (roleChange || activeChange)
            await this.perms.changed(ws, { userIds: [userId] });
        return this.one(ws, userId);
    }
    /** ADM-01 비활성 사용자의 개인 공간 페이지(휴지통 포함)를 대상의 개인 공간 맨 끝으로 (감사 로그) */
    async transferPrivate(a, fromId, toId) {
        const ws = a.workspaceId;
        const from = await this.target(ws, fromId);
        if (from.active)
            throw new DomainError('MEMBER_NOT_DEACTIVATED');
        if (fromId === toId)
            throw new DomainError('VALIDATION_FAILED', '같은 사람입니다');
        // 보안 낮음 6: 관리자는 남의 개인 공간을 자기에게 넘길 수 없다 (개인 공간 열람 우회 방지, 03 §19.3)
        if (toId === a.userId)
            throw new DomainError('FORBIDDEN', '자기에게는 넘길 수 없습니다');
        await this.assertActiveMember(ws, toId);
        const { result } = await this.publisher.run(async (tx, ev) => {
            const { rows: roots } = await tx.execute(sql `
        SELECT id, deleted_at IS NOT NULL AS deleted FROM pages
         WHERE workspace_id = ${ws} AND parent_id IS NULL AND teamspace_id IS NULL AND owner_user_id = ${fromId}
         ORDER BY sort_key COLLATE "C" FOR UPDATE`);
            const { rows: lastRows } = await tx.execute(sql `
        SELECT max(sort_key COLLATE "C") AS k FROM pages
         WHERE workspace_id = ${ws} AND parent_id IS NULL AND teamspace_id IS NULL AND owner_user_id = ${toId}`);
            let last = lastRows[0]?.k ?? null;
            let pageCount = 0;
            for (const r of roots) {
                const key = generateKeyBetween(last, null);
                last = key;
                await tx.execute(sql `UPDATE pages SET sort_key = ${key} WHERE workspace_id = ${ws} AND id = ${r.id}`);
                const moved = await rewriteSubtree(tx, ws, r.id, null, { teamspaceId: null, ownerUserId: toId }, { includeDeleted: true });
                pageCount += moved.length;
            }
            const live = roots.filter((r) => !r.deleted).map((r) => r.id);
            if (live.length)
                ev.emit(ws, 'page.access_changed', { kind: 'pages', pageIds: live }, { pageIds: live });
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'member.private_transferred',
                targetType: 'user',
                targetId: fromId,
                data: { toUserId: toId, rootPageIds: roots.map((r) => r.id), pageCount },
            });
            return { rootPageIds: roots.map((r) => r.id), pageCount };
        });
        if (result.rootPageIds.length) {
            const { rows } = await this.db.execute(sql `
        SELECT id FROM pages WHERE workspace_id = ${ws} AND (id = ANY(${uuidArray(result.rootPageIds)})
           OR ancestor_ids && ${uuidArray(result.rootPageIds)})`);
            await this.perms.changed(ws, { pageIds: rows.map((r) => r.id) });
        }
        return result;
    }
    /** ADM-01 소유권 이전 (소유자만, 경로 분류 workspace.manage_admins): 대상 → 소유자, 나 → 관리자 */
    async transferOwnership(a, toId) {
        const ws = a.workspaceId;
        if (a.workspaceRole !== 'owner')
            throw new DomainError('FORBIDDEN');
        if (toId === a.userId)
            throw new DomainError('ADMIN_SELF_CHANGE');
        const to = await this.assertActiveMember(ws, toId);
        await this.db.transaction(async (tx) => {
            await tx.execute(sql `UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ${ws} AND user_id = ${toId}`);
            await tx.execute(sql `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ${ws} AND user_id = ${a.userId}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'workspace.ownership_transferred',
                targetType: 'user',
                targetId: toId,
                data: { fromRole: to.role },
            });
        });
        await this.perms.changed(ws, { userIds: [a.userId, toId] });
        return { from: await this.one(ws, a.userId), to: await this.one(ws, toId) };
    }
};
AdminMembersService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(SessionService)),
    __param(4, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        SessionService,
        UserRefs])
], AdminMembersService);
export { AdminMembersService };
//# sourceMappingURL=admin-members.service.js.map