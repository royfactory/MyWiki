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
import { Controller, Get, Inject, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { SharedWithMeResponse, TreeQuery, TreeResponse } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, visibleClause, } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getPage, toTreeItem, treeVisible, withVisibleChildren, } from '../pages/page.repo.js';
import { teamspaceAccess } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
const COLS = sql.raw(`p.id, p.workspace_id, p.teamspace_id, p.owner_user_id, p.parent_id, p.sort_key, p.kind, p.database_id,
  p.is_inline_db, p.title, p.icon, p.cover, p.full_width, p.small_text, p.font, p.locked_at, p.locked_by, p.inherit,
  p.boundary_page_id, p.inherit_path, p.ancestor_ids, p.depth, p.created_by, p.updated_by, p.created_at, p.updated_at, p.deleted_at`);
/** 커서 = 마지막 sort_key + id (base64url) */
const encodeCursor = (r) => Buffer.from(JSON.stringify([r.sort_key, r.id])).toString('base64url');
function decodeCursor(c) {
    if (!c)
        return null;
    try {
        const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
        if (Array.isArray(v) &&
            typeof v[0] === 'string' &&
            typeof v[1] === 'string' &&
            /^[0-9a-f-]{36}$/.test(v[1]))
            return [v[0], v[1]];
    }
    catch {
        /* 아래 */
    }
    throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
}
/** PAGE-03 사이드바 트리 (04 §8.3, 05 §4.2). 권한 필터는 visibleClause, 자식은 펼칠 때 */
let TreeController = class TreeController {
    db;
    perms;
    users;
    constructor(db, perms, users) {
        this.db = db;
        this.perms = perms;
        this.users = users;
    }
    async children(a, where, q, vis) {
        const after = decodeCursor(q.cursor);
        const { rows } = await this.db.execute(sql `
      SELECT ${COLS} FROM pages p
       WHERE p.workspace_id = ${a.workspaceId} AND ${where} AND ${treeVisible('p')} AND ${visibleClause('p', vis)}
         ${after ? sql `AND (p.sort_key COLLATE "C", p.id) > (${after[0]} COLLATE "C", ${after[1]}::uuid)` : sql ``}
       ORDER BY p.sort_key COLLATE "C", p.id LIMIT ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const kids = await withVisibleChildren(this.db, a.workspaceId, page.map((r) => r.id), vis);
        return {
            items: page.map((r) => toTreeItem(r, kids.has(r.id))),
            nextCursor: rows.length > q.limit ? encodeCursor(page[page.length - 1]) : null,
        };
    }
    /** 부모가 이 범위의 볼 수 있는 페이지인지 (볼 수 없는 부모면 404 — 존재를 드러내지 않는다) */
    async assertParent(a, parentId, scope) {
        const p = await getPage(this.db, a.workspaceId, parentId);
        if (!p || p.deleted_at || !scope(p) || !(await this.perms.pageRole(a, parentId)))
            throw new DomainError('NOT_FOUND');
    }
    /** 팀스페이스 내용을 볼 수 있어야 한다(공개 또는 멤버). 관리자도 비공개는 멤버여야 한다(⁵) */
    async teamspaceTree(a, id, q) {
        const acc = await teamspaceAccess(this.db, this.perms, a, id);
        if (!acc.canSeeContent)
            throw new DomainError('NOT_FOUND');
        if (q.parentId)
            await this.assertParent(a, q.parentId, (p) => p.teamspace_id === id);
        const where = q.parentId
            ? sql `p.parent_id = ${q.parentId}`
            : sql `p.parent_id IS NULL AND p.teamspace_id = ${id}`;
        return respond(TreeResponse, await this.children(a, where, q, await this.perms.visibility(a)));
    }
    /** 개인 공간 (주인만) */
    async privateTree(a, q) {
        if (q.parentId)
            await this.assertParent(a, q.parentId, (p) => p.teamspace_id === null && p.owner_user_id === a.userId);
        const where = q.parentId
            ? sql `p.parent_id = ${q.parentId}`
            : sql `p.parent_id IS NULL AND p.teamspace_id IS NULL AND p.owner_user_id = ${a.userId}`;
        return respond(TreeResponse, await this.children(a, where, q, await this.perms.visibility(a)));
    }
    /**
     * PAGE-03 공유받은 페이지: 볼 수 있지만 트리의 자리(부모·팀스페이스 루트·내 개인 공간)에서는 안 보이는 페이지.
     * parentId를 주면 그 아래 자식(일반 트리와 같다)
     */
    async shared(a, q) {
        const vis = await this.perms.visibility(a);
        if (q.parentId) {
            await this.assertParent(a, q.parentId, () => true);
            const r = await this.children(a, sql `p.parent_id = ${q.parentId}`, q, vis);
            return respond(SharedWithMeResponse, {
                items: r.items.map((i) => ({ ...i, teamspaceName: null, owner: null })),
                nextCursor: r.nextCursor,
            });
        }
        const subj = await this.perms.subjects(a);
        const seeTs = [...vis.memberTeamspaces, ...vis.openTeamspaces];
        const tsArr = sql `${`{${seeTs.join(',')}}`}::uuid[]`;
        const where = sql `(
      (p.parent_id IS NULL AND p.teamspace_id IS NULL AND p.owner_user_id <> ${a.userId})
      OR (p.parent_id IS NULL AND p.teamspace_id IS NOT NULL AND NOT (p.teamspace_id = ANY(${tsArr})))
      OR (p.parent_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM pages pp WHERE pp.id = p.parent_id AND pp.deleted_at IS NULL AND ${visibleClause('pp', vis)})))`;
        const r = await this.children(a, where, q, vis);
        const ids = r.items.map((i) => i.id);
        const extra = ids.length
            ? (await this.db.execute(sql `
            SELECT p.id, p.owner_user_id, p.teamspace_id, t.name AS ts_name FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
             WHERE p.workspace_id = ${a.workspaceId} AND p.id = ANY(${`{${ids.join(',')}}`}::uuid[])`)).rows
            : [];
        const byId = new Map(extra.map((e) => [e.id, e]));
        const owners = await this.users.load(a.workspaceId, extra.filter((e) => !e.teamspace_id).map((e) => e.owner_user_id));
        return respond(SharedWithMeResponse, {
            items: r.items.map((i) => {
                const e = byId.get(i.id);
                const tsVisible = !!e?.teamspace_id &&
                    (seeTs.includes(e.teamspace_id) || !!subj.teamspaces[e.teamspace_id]);
                return {
                    ...i,
                    teamspaceName: tsVisible ? (e?.ts_name ?? null) : null,
                    owner: e && !e.teamspace_id ? (owners.get(e.owner_user_id ?? '') ?? null) : null,
                };
            }),
            nextCursor: r.nextCursor,
        });
    }
};
__decorate([
    Perm('member'),
    Get('teamspaces/:id/tree'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(TreeQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], TreeController.prototype, "teamspaceTree", null);
__decorate([
    Perm('self'),
    Get('private/tree'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(TreeQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TreeController.prototype, "privateTree", null);
__decorate([
    Perm('self'),
    Get('shared-with-me'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(TreeQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TreeController.prototype, "shared", null);
TreeController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs])
], TreeController);
export { TreeController };
//# sourceMappingURL=tree.controller.js.map