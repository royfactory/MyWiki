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
import { maxRole, ROLE_RANK, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { audit } from '../../common/audit.js';
import { isoOrNull } from '../../common/db/time.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from '../../common/db/pg-error.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { fullHolders, teamspaceOwners } from '../../common/permission/holders.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { viewersFor } from '../../common/permission/viewers.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { getPage, subtree } from '../pages/page.repo.js';
import { rewriteSubtree } from '../pages/tree-ops.js';
import { getTeamspace } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
/** PERM-02~05 (04 §7.4) */
let AccessService = class AccessService {
    db;
    perms;
    publisher;
    users;
    conn;
    constructor(db, perms, publisher, users, conn) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.users = users;
        this.conn = conn;
    }
    async page(a, id) {
        const p = await getPage(this.db, a.workspaceId, id);
        if (!p || p.deleted_at)
            throw new DomainError('NOT_FOUND');
        return p;
    }
    /** 부여 대상 이름 (표시용). 없는 대상은 null */
    async subjects(ws, keys) {
        const out = new Map();
        const ids = (t) => [
            ...new Set(keys.filter((k) => k.type === t).map((k) => k.id)),
        ];
        const users = await this.users.load(ws, ids('user'));
        for (const [id, u] of users)
            out.set(`user:${id}`, {
                type: 'user',
                id,
                name: u.name,
                avatarUrl: u.avatarUrl,
                memberCount: null,
            });
        if (ids('group').length) {
            const { rows } = await this.db.execute(sql `
        SELECT g.id, g.name, (SELECT count(*)::int FROM group_members gm WHERE gm.group_id = g.id) AS n
          FROM groups g WHERE g.workspace_id = ${ws} AND g.id = ANY(${uuidArray(ids('group'))})`);
            for (const g of rows)
                out.set(`group:${g.id}`, {
                    type: 'group',
                    id: g.id,
                    name: g.name,
                    avatarUrl: null,
                    memberCount: g.n,
                });
        }
        if (ids('teamspace').length) {
            const { rows } = await this.db.execute(sql `
        SELECT id, name FROM teamspaces WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ids('teamspace'))}) AND deleted_at IS NULL`);
            for (const t of rows)
                out.set(`teamspace:${t.id}`, {
                    type: 'teamspace',
                    id: t.id,
                    name: t.name,
                    avatarUrl: null,
                    memberCount: null,
                });
        }
        if (ids('workspace').length) {
            const { rows } = await this.db.execute(sql `
        SELECT w.name, (SELECT count(*)::int FROM workspace_members m WHERE m.workspace_id = w.id AND m.deactivated_at IS NULL) AS n
          FROM workspaces w WHERE w.id = ${ws}`);
            if (rows[0])
                out.set(`workspace:${ws}`, {
                    type: 'workspace',
                    id: ws,
                    name: rows[0].name,
                    avatarUrl: null,
                    memberCount: rows[0].n,
                });
        }
        return out;
    }
    /** 유효 부여 목록 (출처 포함). viewer가 못 보는 상위 페이지 제목은 숨긴다 */
    async entries(a, p) {
        const ws = a.workspaceId;
        const { rows: grants } = await this.db.execute(sql `
      SELECT id, page_id, subject_type, subject_id, role, copied_from_inherit FROM page_grants
       WHERE workspace_id = ${ws} AND page_id = ANY(${uuidArray(p.inherit_path)})`);
        const raw = [];
        const titles = new Map();
        const memo = new Map();
        for (const g of grants) {
            if (g.page_id === p.id) {
                raw.push({
                    type: g.subject_type,
                    id: g.subject_id,
                    role: g.role,
                    source: { type: 'direct', grantId: g.id, copiedFromInherit: g.copied_from_inherit },
                });
                continue;
            }
            if (!titles.has(g.page_id)) {
                const visible = await this.perms.pageRole(a, g.page_id, memo);
                titles.set(g.page_id, visible ? ((await getPage(this.db, ws, g.page_id))?.title ?? null) : null);
            }
            raw.push({
                type: g.subject_type,
                id: g.subject_id,
                role: g.role,
                source: { type: 'inherited', pageId: g.page_id, pageTitle: titles.get(g.page_id) ?? null },
            });
        }
        if (p.teamspace_id) {
            const t = await getTeamspace(this.db, ws, p.teamspace_id);
            if (t) {
                if (p.boundary_page_id === null) {
                    raw.push({
                        type: 'teamspace',
                        id: t.id,
                        role: t.member_role,
                        source: { type: 'teamspace_member', teamspaceId: t.id },
                    });
                    if (t.visibility === 'open' && t.nonmember_role !== 'none')
                        raw.push({
                            type: 'workspace',
                            id: ws,
                            role: t.nonmember_role,
                            source: { type: 'teamspace_nonmember', teamspaceId: t.id },
                        });
                }
                if (p.boundary_page_id === null || this.perms.options.teamspaceOwnerSeesAll)
                    for (const o of await teamspaceOwners(this.db, t.id))
                        raw.push({
                            type: 'user',
                            id: o,
                            role: 'full',
                            source: { type: 'teamspace_owner', teamspaceId: t.id },
                        });
            }
        }
        else if (p.owner_user_id && p.boundary_page_id === null) {
            raw.push({
                type: 'user',
                id: p.owner_user_id,
                role: 'full',
                source: { type: 'private_owner' },
            });
        }
        const subj = await this.subjects(ws, raw);
        return raw
            .filter((r) => subj.has(`${r.type}:${r.id}`))
            .map((r) => ({ subject: subj.get(`${r.type}:${r.id}`), role: r.role, source: r.source }))
            .sort((x, y) => ROLE_RANK[y.role] - ROLE_RANK[x.role]);
    }
    async access(a, id) {
        const p = await this.page(a, id);
        const d = await this.perms.can(a, 'page.read', id);
        if (!d.allowed)
            throw new DomainError('NOT_FOUND');
        return {
            pageId: p.id,
            inherit: p.inherit,
            boundaryPageId: p.boundary_page_id,
            myRole: d.role,
            canShare: (await this.perms.can(a, 'page.share', id)).allowed,
            entries: await this.entries(a, p),
        };
    }
    /** 대상이 이 워크스페이스의 활성 사용자·그룹·팀스페이스인지 */
    async assertSubject(ws, type, id) {
        const q = type === 'user'
            ? sql `SELECT 1 FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws} WHERE u.id = ${id} AND u.deactivated_at IS NULL AND m.deactivated_at IS NULL`
            : type === 'group'
                ? sql `SELECT 1 FROM groups WHERE workspace_id = ${ws} AND id = ${id}`
                : type === 'teamspace'
                    ? sql `SELECT 1 FROM teamspaces WHERE workspace_id = ${ws} AND id = ${id} AND deleted_at IS NULL`
                    : sql `SELECT 1 WHERE ${id}::uuid = ${ws}::uuid`;
        if (!(await this.db.execute(q)).rows.length)
            throw new DomainError('VALIDATION_FAILED', '부여할 수 없는 대상입니다');
    }
    /** PERM-04 자기 역할보다 높은 역할은 줄 수 없다 */
    async assertNotAbove(a, pageId, role) {
        const mine = await this.perms.pageRole(a, pageId);
        if (!mine || ROLE_RANK[role] > ROLE_RANK[mine])
            throw new DomainError('ROLE_ABOVE_OWN');
    }
    /** 부여 변경 공통: 쓰기 → access_changed 이벤트 → 감사 로그 → 커밋 → 권한 에포크·collab 재평가 */
    async mutate(a, p, action, data, fn) {
        const ws = a.workspaceId;
        const ids = (await subtree(this.db, ws, p.id, { includeDeleted: true })).map((r) => r.id);
        const { events } = await this.publisher.run(async (tx, ev) => {
            await fn(tx, ev);
            ev.emit(ws, 'page.access_changed', { kind: 'pages', pageIds: [p.id] }, { pageIds: [p.id] });
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action,
                targetType: 'page',
                targetId: p.id,
                data,
            });
        });
        await this.perms.changed(ws, { pageIds: ids });
        return { access: await this.access(a, p.id), seq: events[0]?.seq ?? null };
    }
    shared(ev, ws, pageId, actorId, userId, role) {
        const item = { type: 'shared', userId, pageId, actorId, data: { role } };
        ev.job(ws, 'notify.direct', { items: [item] });
    }
    async addGrant(a, pageId, body) {
        const ws = a.workspaceId;
        const p = await this.page(a, pageId);
        // 보안 낮음 7: DB 행은 DB 페이지의 권한을 그대로 쓴다 (03 §20 규칙 7, 행 단위 권한은 Phase 3)
        if (p.kind === 'row')
            throw new DomainError('VALIDATION_FAILED', 'DB 행에는 따로 권한을 줄 수 없습니다');
        const subjectId = body.subjectType === 'workspace' ? ws : body.subjectId.toLowerCase();
        await this.assertSubject(ws, body.subjectType, subjectId);
        await this.assertNotAbove(a, pageId, body.role);
        return this.mutate(a, p, 'page.grant_added', { subjectType: body.subjectType, subjectId, role: body.role }, async (tx, ev) => {
            const { rows } = await tx.execute(sql `
        INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role, created_by)
        VALUES (${uuidv7()}, ${ws}, ${pageId}, ${body.subjectType}, ${subjectId}, ${body.role}, ${a.userId})
        ON CONFLICT (page_id, subject_type, subject_id) DO UPDATE SET role = EXCLUDED.role, copied_from_inherit = false
        RETURNING role, (xmax = 0) AS inserted`);
            if (body.subjectType === 'user' && rows[0]?.inserted)
                this.shared(ev, ws, pageId, a.userId, subjectId, body.role);
        });
    }
    async grant(a, pageId, grantId) {
        const { rows } = await this.db.execute(sql `
      SELECT id, page_id, subject_type, subject_id, role, copied_from_inherit FROM page_grants
       WHERE workspace_id = ${a.workspaceId} AND page_id = ${pageId} AND id = ${grantId}`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        return rows[0];
    }
    async updateGrant(a, pageId, grantId, role) {
        const p = await this.page(a, pageId);
        const g = await this.grant(a, pageId, grantId);
        await this.assertNotAbove(a, pageId, role);
        return this.mutate(a, p, 'page.grant_changed', { grantId, from: g.role, to: role }, async (tx) => {
            await tx.execute(sql `UPDATE page_grants SET role = ${role}, copied_from_inherit = false WHERE id = ${grantId}`);
        });
    }
    async removeGrant(a, pageId, grantId) {
        const p = await this.page(a, pageId);
        const g = await this.grant(a, pageId, grantId);
        return this.mutate(a, p, 'page.grant_removed', { grantId, subjectType: g.subject_type, subjectId: g.subject_id, role: g.role }, async (tx) => {
            await tx.execute(sql `DELETE FROM page_grants WHERE id = ${grantId}`);
        });
    }
    /**
     * PERM-03 상속 끄기: 현재 유효 부여(상위 부여·팀스페이스 기본·개인 공간 주인)를 이 페이지 직접 부여로 복사하고
     * 끈 사람의 full을 남긴 뒤 이 페이지를 경계로 만든다. 켜기: 직접 부여는 남기고 상위 부여가 다시 더해진다
     */
    async setInherit(a, pageId, inherit) {
        const ws = a.workspaceId;
        const p = await this.page(a, pageId);
        if (p.inherit === inherit)
            return { access: await this.access(a, pageId), seq: null };
        const copies = inherit ? [] : await this.copiesFor(a, p);
        const parent = p.parent_id ? await getPage(this.db, ws, p.parent_id) : null;
        return this.mutate(a, p, 'page.inherit_changed', { inherit, copied: copies.length }, async (tx) => {
            for (const c of copies)
                await tx.execute(sql `
          INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role, copied_from_inherit, created_by)
          VALUES (${uuidv7()}, ${ws}, ${pageId}, ${c.type}, ${c.id}, ${c.role}, true, ${a.userId})
          ON CONFLICT (page_id, subject_type, subject_id) DO UPDATE
            SET role = CASE WHEN role_rank(EXCLUDED.role) > role_rank(page_grants.role) THEN EXCLUDED.role ELSE page_grants.role END`);
            await rewriteSubtree(tx, ws, pageId, parent
                ? {
                    id: parent.id,
                    ancestorIds: parent.ancestor_ids,
                    inheritPath: parent.inherit_path,
                    boundaryPageId: parent.boundary_page_id,
                }
                : null, { teamspaceId: p.teamspace_id, ownerUserId: p.owner_user_id }, { rootInherit: inherit });
        });
    }
    /** 끌 때 복사할 부여 (대상별 최댓값) + 끈 사람 full */
    async copiesFor(a, p) {
        const entries = await this.entries(a, p);
        const best = new Map();
        for (const e of entries) {
            if (e.source.type === 'direct' || e.source.type === 'teamspace_owner')
                continue; // 직접 부여는 이미 있고, 소유자는 규칙 4로 유지
            const k = `${e.subject.type}:${e.subject.id}`;
            const prev = best.get(k);
            best.set(k, { type: e.subject.type, id: e.subject.id, role: maxRole(prev?.role, e.role) });
        }
        best.set(`user:${a.userId}`, { type: 'user', id: a.userId, role: 'full' });
        return [...best.values()];
    }
    /** PERM-03 바꾸기 전 영향 (켤 때는 상위 부여가 더해져 늘어나는 사람, 끌 때는 복사로 유지되므로 보통 0) */
    async inheritPreview(a, pageId, inherit) {
        const ws = a.workspaceId;
        const p = await this.page(a, pageId);
        if (p.inherit === inherit)
            return { gainedViewers: 0, lostViewers: 0, copiedGrants: 0, approximate: false };
        const copies = inherit ? [] : await this.copiesFor(a, p);
        if (!inherit)
            return { gainedViewers: 0, lostViewers: 0, copiedGrants: copies.length, approximate: false };
        const parent = p.parent_id ? await getPage(this.db, ws, p.parent_id) : null;
        const before = await viewersFor(this.db, ws, {
            inheritPath: p.inherit_path,
            atRoot: p.boundary_page_id === null,
            teamspaceId: p.teamspace_id,
            ownerUserId: p.teamspace_id ? null : p.owner_user_id,
        });
        const after = await viewersFor(this.db, ws, {
            inheritPath: parent ? [...parent.inherit_path, p.id] : [p.id],
            atRoot: parent ? parent.boundary_page_id === null : true,
            teamspaceId: p.teamspace_id,
            ownerUserId: p.teamspace_id ? null : p.owner_user_id,
        });
        const gained = [...after].filter((u) => !before.has(u)).length;
        const lost = [...before].filter((u) => !after.has(u)).length;
        // 보안 낮음 9: 내가 볼 수 없는 부모 기준이면 정확한 수(=볼 수 없는 곳의 부여 규모)를 드러내지 않는다 → 10명 단위 근사
        if (parent && !(await this.perms.pageRole(a, parent.id))) {
            const bucket = (n) => (n > 0 ? Math.ceil(n / 10) * 10 : 0);
            return {
                gainedViewers: bucket(gained),
                lostViewers: bucket(lost),
                copiedGrants: 0,
                approximate: true,
            };
        }
        return { gainedViewers: gained, lostViewers: lost, copiedGrants: 0, approximate: false };
    }
    // ── PERM-05 접근 요청 ───────────────────────────────────
    /** 페이지가 있든 없든, 이미 볼 수 있든 같은 응답. 실제 처리는 조건이 맞을 때만 */
    async requestAccess(a, pageId, reason) {
        const ws = a.workspaceId;
        const first = await this.conn.redis.set(`rl:access-req:${a.userId}:${pageId}`, '1', 'EX', 24 * 3600, 'NX');
        if (first !== 'OK')
            return;
        const p = await getPage(this.db, ws, pageId);
        if (!p || p.deleted_at || (await this.perms.pageRole(a, pageId)))
            return;
        let recipients = await fullHolders(this.db, this.perms, ws, pageId);
        if (!recipients.length)
            recipients = await teamspaceOwners(this.db, p.teamspace_id);
        const id = uuidv7();
        try {
            await this.publisher.run(async (tx, ev) => {
                await tx.execute(sql `
          INSERT INTO access_requests (id, workspace_id, page_id, requester_id, reason)
          VALUES (${id}, ${ws}, ${pageId}, ${a.userId}, ${reason ?? null})`);
                const items = recipients.map((u) => ({
                    type: 'access_request',
                    userId: u,
                    pageId,
                    actorId: a.userId,
                    data: { requestId: id, ...(reason ? { snippet: reason.slice(0, 200) } : {}) },
                }));
                if (items.length)
                    ev.job(ws, 'notify.direct', { items });
            });
        }
        catch (err) {
            if (pgErrorCode(err) !== PG_UNIQUE_VIOLATION)
                throw err; // 이미 대기 중인 요청
        }
    }
    async request(a, id) {
        const { rows } = await this.db.execute(sql `
      SELECT id, page_id, requester_id, status FROM access_requests WHERE workspace_id = ${a.workspaceId} AND id = ${id}`);
        const r = rows[0];
        if (!r)
            throw new DomainError('NOT_FOUND');
        await this.perms.assert(a, 'page.share', r.page_id);
        if (r.status !== 'pending')
            throw new DomainError('ACCESS_REQUEST_DECIDED');
        return r;
    }
    async decide(a, id, role) {
        const ws = a.workspaceId;
        const r = await this.request(a, id);
        if (role)
            await this.assertNotAbove(a, r.page_id, role);
        const p = await this.page(a, r.page_id);
        const ids = role ? (await subtree(this.db, ws, p.id)).map((x) => x.id) : [];
        const { result } = await this.publisher.run(async (tx, ev) => {
            if (role)
                await tx.execute(sql `
          INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role, created_by)
          VALUES (${uuidv7()}, ${ws}, ${r.page_id}, 'user', ${r.requester_id}, ${role}, ${a.userId})
          ON CONFLICT (page_id, subject_type, subject_id) DO UPDATE SET role = EXCLUDED.role`);
            const { rows } = await tx.execute(sql `
        UPDATE access_requests SET status = ${role ? 'approved' : 'denied'}, decided_by = ${a.userId}, decided_role = ${role}, decided_at = now()
         WHERE id = ${id} RETURNING id, page_id, status, decided_role, decided_at`);
            if (role)
                ev.emit(ws, 'page.access_changed', { kind: 'pages', pageIds: [r.page_id] }, { pageIds: [r.page_id] });
            // 요청한 사람에게 결과 (거절이면 그 사람은 페이지를 볼 수 없으므로 알림 대상 확인을 건너뛴다)
            if (role)
                ev.job(ws, 'notify.direct', {
                    items: [
                        {
                            type: 'access_decided',
                            userId: r.requester_id,
                            pageId: r.page_id,
                            actorId: a.userId,
                            data: { decision: 'approved', role, requestId: id },
                        },
                    ],
                });
            else
                ev.job(ws, 'notify.direct', {
                    items: [
                        {
                            type: 'access_decided',
                            userId: r.requester_id,
                            pageId: r.page_id,
                            actorId: a.userId,
                            data: { decision: 'denied', requestId: id },
                        },
                    ],
                    allowWithoutAccess: true,
                });
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: role ? 'access_request.approved' : 'access_request.denied',
                targetType: 'page',
                targetId: r.page_id,
                data: { requestId: id, role },
            });
            return rows[0];
        });
        if (role)
            await this.perms.changed(ws, { pageIds: ids });
        return {
            id: result.id,
            pageId: result.page_id,
            status: result.status,
            decidedRole: result.decided_role,
            decidedAt: isoOrNull(result.decided_at),
        };
    }
};
AccessService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(UserRefs)),
    __param(4, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        UserRefs, Object])
], AccessService);
export { AccessService };
//# sourceMappingURL=access.service.js.map