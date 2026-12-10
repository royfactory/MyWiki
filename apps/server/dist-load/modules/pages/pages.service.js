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
import { treeFieldsFor } from '@libro/db';
import { extract } from '@libro/editor';
import { instantiate, replaceVars, templateVars } from '../templates/instantiate.js';
import { copyDatabaseStructure } from '../databases/copy.js';
import { loadVerification } from '../verifications/verification.repo.js';
import { DUPLICATE_SYNC_MAX, LIMITS, PAGE_ACTION_NAMES, PAGE_ACTIONS, roleAtLeast, splitText, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso } from '../../common/db/time.js';
import { uuidv7 } from 'uuidv7';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { pgErrorCode } from '../../common/db/pg-error.js';
import { CONFIG, DB, PROCESSOR } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { decide, effectiveRole } from '../../common/permission/policy.js';
import { viewersFor } from '../../common/permission/viewers.js';
import { CollabCommandClient } from '../../collab/command-client.js';
import { attachedFileIds, stripUnviewableFiles } from '../files/file-access.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { getTeamspace, teamspaceAccess } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
import { countSubtree, getPage, getPages, placementOf, sortKeyFor, subtree, toTreeItem, toTreeItemEvent, withVisibleChildren, } from './page.repo.js';
import { buildDocument, copyDocument, insertPage } from './page.writer.js';
/** 05 §4.5 이동 상한: 하위 1만 개 */
export const MOVE_MAX_PAGES = 10_000;
let PagesService = class PagesService {
    db;
    perms;
    publisher;
    users;
    collab;
    processor;
    config;
    constructor(db, perms, publisher, users, collab, processor, config) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.users = users;
        this.collab = collab;
        this.processor = processor;
        this.config = config;
    }
    /**
     * 새 위치를 확인한다 (PAGE-01·04): 부모 = page.create_child(edit), 팀스페이스 최상위 = 팀스페이스 멤버(⁶),
     * 개인 공간 = 나. 볼 수 없으면 404, 보이지만 안 되면 403, 보관된 팀스페이스는 409
     */
    async resolveTarget(db, actor, loc) {
        const ws = actor.workspaceId;
        if (loc.parentId) {
            await this.perms.assert(actor, 'page.create_child', loc.parentId);
            const parent = await getPage(db, ws, loc.parentId);
            if (!parent || parent.deleted_at)
                throw new DomainError('NOT_FOUND');
            if (parent.kind !== 'page')
                throw new DomainError('VALIDATION_FAILED', '이 페이지 아래에는 하위 페이지를 둘 수 없습니다');
            if (parent.depth + 1 > LIMITS.treeDepthMax)
                throw new DomainError('PAGE_DEPTH_LIMIT');
            return {
                placement: {
                    parentId: parent.id,
                    teamspaceId: parent.teamspace_id,
                    ownerUserId: parent.owner_user_id,
                },
                parent: {
                    id: parent.id,
                    ancestorIds: parent.ancestor_ids,
                    inheritPath: parent.inherit_path,
                    boundaryPageId: parent.boundary_page_id,
                    depth: parent.depth,
                },
            };
        }
        if (loc.teamspaceId) {
            const acc = await teamspaceAccess(db, this.perms, actor, loc.teamspaceId);
            // 비공개 팀스페이스 비멤버는 teamspaceAccess가 404. 존재가 보이는 관리자는 403 (⁵⁶)
            if (!acc.canSeeContent)
                throw new DomainError('FORBIDDEN');
            if (acc.row.archived_at)
                throw new DomainError('TEAMSPACE_ARCHIVED');
            if (!acc.allowed('teamspace.create_root_page'))
                throw new DomainError('FORBIDDEN');
            return {
                placement: { parentId: null, teamspaceId: acc.row.id, ownerUserId: null },
                parent: null,
            };
        }
        return {
            placement: { parentId: null, teamspaceId: null, ownerUserId: actor.userId },
            parent: null,
        };
    }
    /** 원래 위치에서 빼낼 수 있는가 (PAGE-04 "원래 부모 edit") */
    async assertCanLeave(actor, row) {
        if (row.parent_id)
            return void (await this.perms.assert(actor, 'page.create_child', row.parent_id));
        if (row.teamspace_id) {
            const acc = await teamspaceAccess(this.db, this.perms, actor, row.teamspace_id);
            if (acc.row.archived_at)
                throw new DomainError('TEAMSPACE_ARCHIVED');
            if (!acc.allowed('teamspace.create_root_page'))
                throw new DomainError('FORBIDDEN');
            return;
        }
        if (row.owner_user_id !== actor.userId)
            throw new DomainError('FORBIDDEN');
    }
    // ── PAGE-01 생성 ────────────────────────────────────────
    async create(actor, body) {
        const ws = actor.workspaceId;
        const target = await this.resolveTarget(this.db, actor, body);
        let json = null;
        let templateSourceId = null;
        let tplTitle;
        let tplIcon;
        if (body.templateId) {
            const t = await this.templateContent(actor, body.templateId);
            json = t.json;
            tplTitle = t.title;
            tplIcon = t.icon ?? undefined;
            templateSourceId = body.templateId;
        }
        // 클라이언트가 정한 ID는 한 번도 쓰인 적 없어야 한다 (휴지통·영구 삭제 포함, 0003 page_tombstones)
        if (body.id) {
            const { rows } = await this.db.execute(sql `
        SELECT 1 FROM pages WHERE id = ${body.id} UNION ALL SELECT 1 FROM page_tombstones WHERE id = ${body.id} LIMIT 1`);
            if (rows.length)
                throw new DomainError('CONFLICT', '쓸 수 없는 페이지 ID입니다');
        }
        const title = body.title ?? tplTitle ?? '';
        const icon = body.icon ?? tplIcon ?? null;
        const doc = buildDocument(this.processor, json, title);
        try {
            const { result, events: recorded } = await this.publisher.run(async (tx, events) => {
                const sortKey = await sortKeyFor(tx, ws, target.placement, body);
                const row = await insertPage(tx, ws, {
                    ...(body.id ? { id: body.id.toLowerCase() } : {}),
                    placement: target.placement,
                    parent: target.parent,
                    sortKey,
                    kind: 'page',
                    title,
                    icon,
                    createdBy: actor.userId,
                    templateSourceId,
                }, doc, this.processor.schemaVersion);
                events.emit(ws, 'page.created', { kind: 'pages', pageIds: [row.id] }, { page: toTreeItemEvent(row) });
                return row;
            });
            const page = await this.dto(actor, result);
            return { page, treeItem: toTreeItem(result, false), seq: recorded[0].seq };
        }
        catch (err) {
            if (pgErrorCode(err) === '23505')
                throw new DomainError('CONFLICT', '이미 있는 페이지 ID입니다');
            throw err;
        }
    }
    /** 템플릿 본문 (볼 수 있는 범위: builtin·workspace·내 팀스페이스·내 것) */
    async templateContent(actor, templateId) {
        const subj = await this.perms.subjects(actor);
        const { rows } = await this.db.execute(sql `
      SELECT content_json, title, icon, source_page_id FROM templates
       WHERE workspace_id = ${actor.workspaceId} AND id = ${templateId}
         AND (scope IN ('builtin', 'workspace')
           OR (scope = 'teamspace' AND teamspace_id = ANY(${`{${Object.keys(subj.teamspaces).join(',')}}`}::uuid[]))
           OR (scope = 'user' AND owner_user_id = ${actor.userId}))`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        // TPL-02 변수는 적용 시점 값으로
        const vars = await templateVars(this.db, actor);
        // M3·M4 보안 높음 1: 템플릿 원본 페이지 첨부 + 적용하는 사람이 볼 수 있는 파일만 (insertPage는 그대로 첨부한다)
        const content = await stripUnviewableFiles(this.db, this.perms, actor, rows[0].content_json, await attachedFileIds(this.db, actor.workspaceId, rows[0].source_page_id));
        return {
            json: instantiate(content, vars),
            title: replaceVars(rows[0].title, vars),
            icon: rows[0].icon,
        };
    }
    // ── PAGE-02·06 조회 ─────────────────────────────────────
    async facts(actor, id) {
        const f = await this.perms.facts(actor, id);
        if (!f)
            throw new DomainError('NOT_FOUND');
        return f;
    }
    async meta(actor, row, facts) {
        const f = facts ?? (await this.facts(actor, row.id));
        const role = effectiveRole(f, this.perms.options);
        if (!role)
            throw new DomainError('NOT_FOUND');
        const allowedActions = PAGE_ACTION_NAMES.filter((a) => !('trash' in PAGE_ACTIONS[a]) && decide(a, f, this.perms.options).allowed);
        const refs = await this.users.load(actor.workspaceId, [
            row.created_by,
            row.updated_by,
            row.locked_by,
        ]);
        const { rows: fol } = await this.db.execute(sql `SELECT muted FROM page_followers WHERE page_id = ${row.id} AND user_id = ${actor.userId}`);
        const editable = allowedActions.includes('page.edit');
        return {
            id: row.id,
            workspaceId: row.workspace_id,
            teamspaceId: row.teamspace_id,
            ownerUserId: row.teamspace_id ? null : row.owner_user_id,
            parentId: row.parent_id,
            kind: row.kind,
            databaseId: row.database_id,
            title: row.title,
            icon: row.icon,
            cover: row.cover,
            fullWidth: row.full_width,
            smallText: row.small_text,
            font: row.font,
            inherit: row.inherit,
            locked: row.locked_at
                ? { at: iso(row.locked_at), by: refs.get(row.locked_by ?? '') ?? null }
                : null,
            myRole: role,
            allowedActions,
            following: !!fol[0] && !fol[0].muted,
            readOnlyReason: editable
                ? null
                : f.teamspace?.archived
                    ? 'archived'
                    : row.locked_at && roleAtLeast(role, 'edit')
                        ? 'locked'
                        : 'role',
            createdAt: iso(row.created_at),
            createdBy: refs.get(row.created_by ?? '') ?? null,
            updatedAt: iso(row.updated_at),
            updatedBy: refs.get(row.updated_by ?? '') ?? null,
        };
    }
    async get(actor, id) {
        const row = await getPage(this.db, actor.workspaceId, id);
        if (!row || row.deleted_at)
            throw new DomainError('NOT_FOUND');
        return this.dto(actor, row);
    }
    async dto(actor, row) {
        const [meta, breadcrumb, doc, verification] = await Promise.all([
            this.meta(actor, row),
            this.breadcrumb(actor, row),
            this.db.execute(sql `SELECT content_json, doc_version FROM page_documents WHERE page_id = ${row.id} AND workspace_id = ${actor.workspaceId}`),
            this.verification(actor, row.id),
        ]);
        const d = doc.rows[0];
        return {
            ...meta,
            breadcrumb,
            contentJson: (d?.content_json ?? {
                type: 'doc',
                content: [{ type: 'paragraph' }],
            }),
            docVersion: Number(d?.doc_version ?? 0),
            verification,
        };
    }
    async verification(actor, pageId) {
        return loadVerification(this.db, this.users, actor.workspaceId, pageId);
    }
    /** PAGE-06 이동 경로. 볼 수 없는 상위는 제목 없이 하나의 {hidden:true}로 합친다 */
    async breadcrumb(actor, row) {
        const ws = actor.workspaceId;
        const ancestors = await getPages(this.db, ws, row.ancestor_ids);
        const byId = new Map(ancestors.map((a) => [a.id, a]));
        const memo = new Map();
        const items = [];
        for (const id of row.ancestor_ids) {
            const a = byId.get(id);
            const visible = a && !a.deleted_at && (await this.perms.pageRole(actor, id, memo));
            if (visible)
                items.push({ hidden: false, id: a.id, title: a.title, icon: a.icon, kind: a.kind });
            else if (!items.length || !items[items.length - 1].hidden)
                items.push({ hidden: true });
        }
        items.push({ hidden: false, id: row.id, title: row.title, icon: row.icon, kind: row.kind });
        let root = { type: 'shared' };
        if (row.teamspace_id) {
            const t = await getTeamspace(this.db, ws, row.teamspace_id);
            const subj = await this.perms.subjects(actor);
            if (t && (t.visibility === 'open' || subj.teamspaces[t.id]))
                root = { type: 'teamspace', id: t.id, name: t.name, icon: t.icon };
        }
        else if (row.owner_user_id === actor.userId)
            root = { type: 'private' };
        return { root, items };
    }
    async breadcrumbOf(actor, id) {
        const row = await getPage(this.db, actor.workspaceId, id);
        if (!row || row.deleted_at)
            throw new DomainError('NOT_FOUND');
        return this.breadcrumb(actor, row);
    }
    /** PAGE-06 페이지 정보 */
    async info(actor, id) {
        const row = await getPage(this.db, actor.workspaceId, id);
        if (!row || row.deleted_at)
            throw new DomainError('NOT_FOUND');
        const { rows } = await this.db.execute(sql `SELECT text_content, content_json FROM page_documents WHERE page_id = ${id} AND workspace_id = ${actor.workspaceId}`);
        const body = splitText(rows[0]?.text_content ?? '').bodyText;
        const refs = await this.users.load(actor.workspaceId, [row.created_by, row.updated_by]);
        return {
            createdAt: iso(row.created_at),
            createdBy: refs.get(row.created_by ?? '') ?? null,
            updatedAt: iso(row.updated_at),
            updatedBy: refs.get(row.updated_by ?? '') ?? null,
            charCount: body.replace(/\s/g, '').length,
            charCountWithSpaces: body.replace(/\n/g, '').length,
            blockCount: rows[0] ? extract(rows[0].content_json).blockIds.length : 0,
            verification: await this.verification(actor, id),
        };
    }
    // ── PAGE-02·05 수정 ─────────────────────────────────────
    async update(actor, id, body) {
        const ws = actor.workspaceId;
        const { locked, ...rest } = body;
        if (locked !== undefined)
            await this.perms.assert(actor, 'page.lock', id);
        if (Object.keys(rest).length)
            await this.perms.assert(actor, 'page.edit', id);
        for (const ref of [rest.icon, rest.cover])
            if (ref && ref.type === 'file')
                await this.assertFileInWorkspace(ws, ref.fileId);
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            const set = [];
            if ('icon' in rest)
                set.push(sql `icon = ${rest.icon ? JSON.stringify(rest.icon) : null}::jsonb`);
            if ('cover' in rest)
                set.push(sql `cover = ${rest.cover ? JSON.stringify(rest.cover) : null}::jsonb`);
            if (rest.fullWidth !== undefined)
                set.push(sql `full_width = ${rest.fullWidth}`);
            if (rest.smallText !== undefined)
                set.push(sql `small_text = ${rest.smallText}`);
            if (rest.font !== undefined)
                set.push(sql `font = ${rest.font}`);
            if (locked !== undefined)
                set.push(locked
                    ? sql `locked_at = COALESCE(locked_at, now()), locked_by = COALESCE(locked_by, ${actor.userId}::uuid)`
                    : sql `locked_at = NULL, locked_by = NULL`);
            set.push(sql `updated_at = now()`);
            await tx.execute(sql `UPDATE pages SET ${sql.join(set, sql `, `)} WHERE workspace_id = ${ws} AND id = ${id}`);
            ev.emit(ws, 'page.updated', { kind: 'pages', pageIds: [id] }, { pageId: id, changes: body });
            return (await getPage(tx, ws, id));
        });
        if (locked !== undefined)
            await this.perms.changed(ws, { pageIds: [id] });
        return { page: await this.meta(actor, result), seq: events[0]?.seq ?? null };
    }
    async assertFileInWorkspace(ws, fileId) {
        const { rows } = await this.db.execute(sql `SELECT 1 FROM files WHERE workspace_id = ${ws} AND id = ${fileId} AND status <> 'rejected'`);
        if (!rows.length)
            throw new DomainError('VALIDATION_FAILED', '파일을 찾을 수 없습니다');
    }
    // ── VER-04 휴지통으로 ───────────────────────────────────
    async trash(actor, id) {
        const ws = actor.workspaceId;
        const batch = uuidv7();
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            const row = await getPage(tx, ws, id, { forUpdate: true });
            if (!row || row.deleted_at)
                throw new DomainError('NOT_FOUND');
            const { rows } = await tx.execute(sql `
        UPDATE pages SET deleted_at = now(), deleted_by = ${actor.userId}, trash_batch_id = ${batch},
               trash_origin = CASE WHEN id = ${id} THEN ${JSON.stringify({ parentId: row.parent_id, teamspaceId: row.teamspace_id, sortKey: row.sort_key })}::jsonb END
         WHERE workspace_id = ${ws} AND (id = ${id} OR ${id} = ANY(ancestor_ids)) AND deleted_at IS NULL
         RETURNING id`);
            const ids = rows.map((r) => r.id);
            await tx.execute(sql `UPDATE search_docs SET deleted = true WHERE workspace_id = ${ws} AND page_id = ANY(${`{${ids.join(',')}}`}::uuid[])`);
            ev.emit(ws, 'page.trashed', { kind: 'pages', pageIds: [id] }, { rootId: id, parentId: row.parent_id, teamspaceId: row.teamspace_id });
            return ids;
        });
        await this.perms.changed(ws, { pageIds: result });
        return { trashBatchId: batch, count: result.length, seq: events[0].seq };
    }
    // ── PAGE-04 이동 ────────────────────────────────────────
    /** 옮기는 사람이 볼 수 없는 하위 수 (H2: 숨은 하위를 다른 팀스페이스로 끌고 가 장악하지 못하게) */
    async hiddenDescendants(actor, id) {
        const rows = await subtree(this.db, actor.workspaceId, id);
        const memo = new Map();
        let hidden = 0;
        for (const r of rows)
            if (r.id !== id && !(await this.perms.pageRole(actor, r.id, memo)))
                hidden++;
        return { rows, hidden };
    }
    /** 권한 확인(원래 위치에서 빼기·새 위치에 넣기) → 순환 → 볼 수 없는 하위 → 크기·깊이 순서 */
    async moveCheck(actor, id, loc) {
        const ws = actor.workspaceId;
        const row = await getPage(this.db, ws, id);
        if (!row || row.deleted_at)
            throw new DomainError('NOT_FOUND');
        if (row.kind === 'row')
            throw new DomainError('VALIDATION_FAILED', 'DB 행은 옮길 수 없습니다');
        await this.assertCanLeave(actor, row);
        const target = await this.resolveTarget(this.db, actor, loc);
        const base = { row, target, count: 0, hidden: 0, rows: [] };
        if (target.parent && (target.parent.id === id || target.parent.ancestorIds.includes(id)))
            return { ...base, error: 'cycle' };
        const { count, maxDepth } = await countSubtree(this.db, ws, id);
        if (count > MOVE_MAX_PAGES)
            return { ...base, count, error: 'too_large' };
        const { rows, hidden } = await this.hiddenDescendants(actor, id);
        if (hidden > 0)
            return { ...base, count, hidden, rows, error: 'hidden_descendants' };
        const depthBase = target.parent ? target.parent.depth + 1 : 0;
        if (depthBase + (maxDepth - row.depth) > LIMITS.treeDepthMax)
            return { ...base, count, rows, error: 'depth' };
        return { ...base, count, rows, error: null };
    }
    async move(actor, id, body) {
        const ws = actor.workspaceId;
        const chk = await this.moveCheck(actor, id, body);
        if (chk.error === 'cycle')
            throw new DomainError('PAGE_MOVE_CYCLE');
        if (chk.error === 'hidden_descendants')
            throw new DomainError('PAGE_MOVE_HIDDEN_DESCENDANTS', undefined, { count: chk.hidden });
        if (chk.error === 'too_large')
            throw new DomainError('PAGE_TREE_TOO_LARGE');
        if (chk.error === 'depth')
            throw new DomainError('PAGE_DEPTH_LIMIT');
        const target = chk.target;
        const from = placementOf(chk.row);
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            // 대상과 하위를 잠그고 다시 확인한다 (동시 이동은 나중 요청이 이긴다)
            // M3·M4 보안 중간 2: 휴지통에 있는 하위도 경로를 다시 계산한다 (복원했을 때 옛 권한 경로가 남지 않게)
            const rows = await subtree(tx, ws, id, { forUpdate: true, includeDeleted: true });
            const root = rows[0];
            if (!root || root.id !== id || root.deleted_at)
                throw new DomainError('NOT_FOUND');
            if (target.placement.parentId) {
                const p = await getPage(tx, ws, target.placement.parentId, { forUpdate: true });
                if (!p || p.deleted_at)
                    throw new DomainError('NOT_FOUND');
                if (p.id === id || p.ancestor_ids.includes(id))
                    throw new DomainError('PAGE_MOVE_CYCLE');
                target.parent = {
                    id: p.id,
                    ancestorIds: p.ancestor_ids,
                    inheritPath: p.inherit_path,
                    boundaryPageId: p.boundary_page_id,
                    depth: p.depth,
                };
            }
            const sortKey = await sortKeyFor(tx, ws, target.placement, body, id);
            // 하위 전체의 경로 재계산 (깊이 순이라 부모가 먼저 계산된다)
            const fields = new Map();
            const updates = [];
            for (const r of rows) {
                const parent = r.id === id ? target.parent : (fields.get(r.parent_id) ?? null);
                const f = treeFieldsFor(parent, r.id, r.inherit);
                fields.set(r.id, { id: r.id, ...f });
                updates.push({
                    id: r.id,
                    anc: f.ancestorIds,
                    path: f.inheritPath,
                    boundary: f.boundaryPageId,
                    depth: f.depth,
                });
            }
            const payload = JSON.stringify(updates);
            await tx.execute(sql `
        UPDATE pages p SET
          ancestor_ids = ARRAY(SELECT jsonb_array_elements_text(x.v->'anc'))::uuid[],
          inherit_path = ARRAY(SELECT jsonb_array_elements_text(x.v->'path'))::uuid[],
          boundary_page_id = (x.v->>'boundary')::uuid,
          depth = (x.v->>'depth')::smallint,
          teamspace_id = ${target.placement.teamspaceId}::uuid,
          owner_user_id = ${target.placement.ownerUserId}::uuid
          FROM jsonb_array_elements(${payload}::jsonb) x(v)
         WHERE p.workspace_id = ${ws} AND p.id = (x.v->>'id')::uuid`);
            await tx.execute(sql `
        UPDATE pages SET parent_id = ${target.placement.parentId}::uuid, sort_key = ${sortKey}, updated_at = now()
         WHERE workspace_id = ${ws} AND id = ${id}`);
            await tx.execute(sql `
        UPDATE search_docs s SET
          inherit_path = ARRAY(SELECT jsonb_array_elements_text(x.v->'path'))::uuid[],
          boundary_page_id = (x.v->>'boundary')::uuid,
          teamspace_id = ${target.placement.teamspaceId}::uuid,
          owner_user_id = ${target.placement.ownerUserId}::uuid
          FROM jsonb_array_elements(${payload}::jsonb) x(v)
         WHERE s.workspace_id = ${ws} AND s.page_id = (x.v->>'id')::uuid`);
            const moved = (await getPage(tx, ws, id));
            // H1: 옮겨진 페이지를 볼 수 있는 사람에게만 page.moved (제목·아이콘 포함)
            ev.emit(ws, 'page.moved', { kind: 'pages', pageIds: [id] }, {
                pageId: id,
                from,
                to: placementOf(moved),
                sortKey,
                page: toTreeItemEvent(moved),
                descendantCount: rows.filter((r) => !r.deleted_at).length - 1,
            });
            // 위치가 바뀌었으면 이전 위치에서만 보이던 사람에게 "트리에서 빼라" (제목 없음, Gateway가 이전 위치 역할로 거른다)
            const to = placementOf(moved);
            if (to.parentId !== from.parentId ||
                to.teamspaceId !== from.teamspaceId ||
                to.ownerUserId !== from.ownerUserId)
                ev.emit(ws, 'page.removed_from_tree', { kind: 'pages', pageIds: [id] }, {
                    pageId: id,
                    fromParentId: from.parentId,
                    teamspaceId: from.teamspaceId,
                    _from: {
                        inheritPath: root.inherit_path,
                        atRoot: root.boundary_page_id === null,
                        teamspaceId: root.teamspace_id,
                        ownerUserId: root.teamspace_id ? null : root.owner_user_id,
                    },
                });
            if (from.teamspaceId !== target.placement.teamspaceId)
                await audit(tx, {
                    workspaceId: ws,
                    actorId: actor.userId,
                    action: 'page.moved_across',
                    targetType: 'page',
                    targetId: id,
                    data: { from, to: target.placement, count: rows.length },
                });
            return { moved, ids: rows.map((r) => r.id) };
        });
        await this.perms.changed(ws, { pageIds: result.ids });
        const vis = await this.perms.visibility(actor);
        const kids = await withVisibleChildren(this.db, ws, [id], vis);
        return {
            treeItem: toTreeItem(result.moved, kids.has(id)),
            from,
            to: placementOf(result.moved),
            seq: events[0].seq,
        };
    }
    /**
     * PAGE-04 이동 미리보기: 옮겨지는 하위 전체 기준으로, 하나라도 새로 볼 수 있게 되는 사람·볼 수 없게 되는 사람 수와 사유.
     * 부여가 없는 하위는 부모와 같은 사람이 보므로, 루트·직접 부여가 있는 페이지·상속 경계만 계산한다(최대 300)
     */
    async movePreview(actor, id, loc) {
        const ws = actor.workspaceId;
        const empty = {
            gainedViewers: 0,
            lostViewers: 0,
            reasons: [],
            crossTeamspace: false,
            descendantCount: 0,
            hiddenDescendants: 0,
            approximate: false,
        };
        let chk;
        try {
            chk = await this.moveCheck(actor, id, loc);
        }
        catch (err) {
            if (err instanceof DomainError &&
                (err.code === 'FORBIDDEN' || err.code === 'TEAMSPACE_ARCHIVED'))
                return { allowed: false, reason: 'forbidden_target', ...empty };
            throw err;
        }
        const descendantCount = Math.max(0, chk.count - 1);
        if (chk.error)
            return {
                allowed: false,
                reason: chk.error,
                ...empty,
                descendantCount,
                hiddenDescendants: chk.hidden,
            };
        const { row, target, rows } = chk;
        // 새 위치에서의 경로 (move()와 같은 계산)
        const next = new Map();
        for (const r of rows) {
            const parent = r.id === id ? target.parent : (next.get(r.parent_id) ?? null);
            next.set(r.id, { id: r.id, ...treeFieldsFor(parent, r.id, r.inherit) });
        }
        const ids = rows.map((r) => r.id);
        const granted = new Set((await this.db.execute(sql `
          SELECT DISTINCT page_id FROM page_grants WHERE workspace_id = ${ws} AND page_id = ANY(${`{${ids.join(',')}}`}::uuid[])`)).rows.map((r) => r.page_id));
        const LIMIT = 300;
        const picked = rows.filter((r) => r.id === id || granted.has(r.id) || !r.inherit);
        const sample = picked.slice(0, LIMIT);
        const gained = new Set();
        const lost = new Set();
        for (const r of sample) {
            const n = next.get(r.id);
            const [before, after] = await Promise.all([
                viewersFor(this.db, ws, {
                    inheritPath: r.inherit_path,
                    atRoot: r.boundary_page_id === null,
                    teamspaceId: r.teamspace_id,
                    ownerUserId: r.teamspace_id ? null : r.owner_user_id,
                }),
                viewersFor(this.db, ws, {
                    inheritPath: n.inheritPath,
                    atRoot: n.boundaryPageId === null,
                    teamspaceId: target.placement.teamspaceId,
                    ownerUserId: target.placement.ownerUserId,
                }),
            ]);
            for (const u of after)
                if (!before.has(u))
                    gained.add(u);
            for (const u of before)
                if (!after.has(u))
                    lost.add(u);
        }
        const reasons = [];
        const cross = row.teamspace_id !== target.placement.teamspaceId;
        if (cross && row.teamspace_id && target.placement.teamspaceId)
            reasons.push('teamspace_defaults_change');
        if (row.teamspace_id && !target.placement.teamspaceId)
            reasons.push('to_private');
        if (!row.teamspace_id && target.placement.teamspaceId)
            reasons.push('from_private');
        if (row.inherit) {
            const oldAncestors = row.inherit_path.filter((p) => p !== id);
            const newAncestors = next.get(id).inheritPath.filter((p) => p !== id);
            const hasGrant = async (pages) => pages.length > 0 &&
                (await this.db.execute(sql `SELECT 1 FROM page_grants WHERE workspace_id = ${ws} AND page_id = ANY(${`{${pages.join(',')}}`}::uuid[]) LIMIT 1`)).rows.length > 0;
            if (await hasGrant(oldAncestors.filter((p) => !newAncestors.includes(p))))
                reasons.push('ancestor_grants_lost');
            if (await hasGrant(newAncestors.filter((p) => !oldAncestors.includes(p))))
                reasons.push('ancestor_grants_gained');
        }
        if (rows.some((r) => r.id !== id && !r.inherit))
            reasons.push('restricted_descendants_kept');
        return {
            allowed: true,
            reason: null,
            gainedViewers: gained.size,
            lostViewers: lost.size,
            reasons,
            crossTeamspace: cross,
            descendantCount,
            hiddenDescendants: 0,
            approximate: picked.length > LIMIT,
        };
    }
    // ── PAGE-05 복제 ────────────────────────────────────────
    /**
     * 복제할 페이지: 볼 수 있는 하위만(안 보이는 페이지는 그 아래까지 뺀다). DB는 행과 함께, 페이지 안 인라인 DB도 함께 (M4).
     * 하위를 빼고 복제해도 DB 행·인라인 DB(와 그 행)는 그 페이지의 일부라 들어간다
     */
    async duplicateSources(actor, id, includeChildren) {
        const ws = actor.workspaceId;
        const all = await subtree(this.db, ws, id);
        const rootRow = all.find((r) => r.id === id);
        if (!rootRow)
            return [];
        const byId = new Map(all.map((r) => [r.id, r]));
        /** 하위를 빼도 들어가는 것: 루트부터 행·인라인 DB만 거쳐 닿는 페이지 */
        const partOfRoot = (r) => {
            let cur = r;
            while (cur && cur.id !== id) {
                if (cur.kind !== 'row' && !cur.is_inline_db)
                    return false;
                cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
            }
            return !!cur;
        };
        const rows = includeChildren ? all : all.filter((r) => r.id === id || partOfRoot(r));
        const keep = new Set();
        const memo = new Map();
        const out = [];
        for (const r of rows) {
            if (r.id === id && r.kind === 'row')
                continue;
            if (r.id !== id && !keep.has(r.parent_id))
                continue;
            if (!(await this.perms.pageRole(actor, r.id, memo)))
                continue;
            keep.add(r.id);
            out.push(r);
        }
        return out;
    }
    async duplicate(actor, id, body) {
        const ws = actor.workspaceId;
        const src = await getPage(this.db, ws, id);
        if (!src || src.deleted_at)
            throw new DomainError('NOT_FOUND');
        if (src.kind === 'row')
            throw new DomainError('VALIDATION_FAILED', 'DB 행은 여기서 복제하지 않습니다');
        const hasLoc = body.parentId !== undefined || body.teamspaceId !== undefined || body.private !== undefined;
        const loc = hasLoc
            ? body
            : src.parent_id
                ? { parentId: src.parent_id }
                : src.teamspace_id
                    ? { teamspaceId: src.teamspace_id }
                    : { private: true };
        const target = await this.resolveTarget(this.db, actor, loc);
        const sources = await this.duplicateSources(actor, id, body.includeChildren);
        if (!sources.length)
            throw new DomainError('NOT_FOUND');
        const sameSpot = !hasLoc;
        if (sources.length > DUPLICATE_SYNC_MAX) {
            const jobId = uuidv7();
            await this.publisher.run(async (tx) => {
                await tx.execute(sql `INSERT INTO jobs (id, workspace_id, type, payload) VALUES (${jobId}, ${ws}, 'page.duplicate', ${JSON.stringify({
                    actorId: actor.userId,
                    sourceId: id,
                    includeChildren: body.includeChildren,
                    location: loc,
                    afterId: sameSpot ? id : null,
                })}::jsonb)`);
            });
            await this.publisher.wakeWorker();
            return { mode: 'async', jobId, count: sources.length };
        }
        const r = await this.copyTree(actor, sources, target, sameSpot ? id : null);
        return { mode: 'sync', treeItem: toTreeItem(r.root, r.count > 1), count: r.count, seq: r.seq };
    }
    /** 복사 실행 (동기 경로와 worker가 같이 쓴다). 직접 부여는 복사하지 않고 모두 상속(새 위치 기준) */
    async copyTree(actor, sources, target, afterId) {
        const ws = actor.workspaceId;
        const docs = new Map((await this.db.execute(sql `
          SELECT page_id, ydoc_state FROM page_documents WHERE workspace_id = ${ws} AND page_id = ANY(${`{${sources.map((s) => s.id).join(',')}}`}::uuid[])`)).rows.map((r) => [r.page_id, new Uint8Array(r.ydoc_state)]));
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            const idMap = new Map();
            let root = null;
            for (const s of sources) {
                const isRoot = s === sources[0];
                const title = isRoot ? `${s.title || '제목 없음'} (사본)`.slice(0, 200) : s.title;
                const parentCopy = isRoot ? null : idMap.get(s.parent_id);
                const placement = isRoot
                    ? target.placement
                    : {
                        parentId: parentCopy.id,
                        teamspaceId: target.placement.teamspaceId,
                        ownerUserId: target.placement.ownerUserId,
                    };
                const parent = isRoot
                    ? target.parent
                    : {
                        id: parentCopy.id,
                        ancestorIds: parentCopy.ancestor_ids,
                        inheritPath: parentCopy.inherit_path,
                        boundaryPageId: parentCopy.boundary_page_id,
                    };
                const sortKey = isRoot
                    ? await sortKeyFor(tx, ws, placement, afterId ? { afterId } : {})
                    : s.sort_key;
                const state = docs.get(s.id);
                const doc = state
                    ? copyDocument(this.processor, state, title)
                    : buildDocument(this.processor, null, title);
                const row = await insertPage(tx, ws, {
                    placement,
                    parent,
                    sortKey,
                    kind: s.kind,
                    title,
                    icon: s.icon,
                    createdBy: actor.userId,
                    databaseId: s.database_id ? (idMap.get(s.database_id)?.id ?? null) : null,
                }, doc, this.processor.schemaVersion);
                await tx.execute(sql `UPDATE pages SET cover = ${s.cover ? JSON.stringify(s.cover) : null}::jsonb, full_width = ${s.full_width},
                               small_text = ${s.small_text}, font = ${s.font} WHERE id = ${row.id}`);
                if (s.is_inline_db)
                    await tx.execute(sql `UPDATE pages SET is_inline_db = true WHERE id = ${row.id}`);
                idMap.set(s.id, row);
                if (isRoot)
                    root = row;
            }
            // M4: DB 속성·값·보기·행 템플릿도 복사 (옵션 ID는 그대로, 속성·행 ID는 새로)
            await copyDatabaseStructure(tx, ws, new Map([...idMap].map(([k, v]) => [k, v.id])), sources);
            ev.emit(ws, 'page.created', { kind: 'pages', pageIds: [root.id] }, { page: toTreeItemEvent(root) });
            return { root: root, count: sources.length };
        });
        return { ...result, seq: events[0].seq };
    }
    // ── PAGE-07 방문 ────────────────────────────────────────
    async visit(actor, id) {
        const ws = actor.workspaceId;
        await this.db.execute(sql `
      INSERT INTO page_visits (user_id, page_id, workspace_id) VALUES (${actor.userId}, ${id}, ${ws})
      ON CONFLICT (user_id, page_id) DO UPDATE SET visited_at = now(), visit_count = page_visits.visit_count + 1`);
        // 사용자당 최근 200개 유지 (05 §3.9)
        await this.db.execute(sql `
      DELETE FROM page_visits WHERE user_id = ${actor.userId} AND workspace_id = ${ws} AND page_id IN (
        SELECT page_id FROM page_visits WHERE user_id = ${actor.userId} AND workspace_id = ${ws}
         ORDER BY visited_at DESC OFFSET 200)`);
    }
    // ── BLK-06 블록을 다른 페이지로 ─────────────────────────
    async moveBlocks(actor, id, body) {
        const target = body.targetPageId.toLowerCase();
        if (target === id)
            throw new DomainError('VALIDATION_FAILED', '같은 페이지로는 옮길 수 없습니다');
        await this.perms.assert(actor, 'page.edit', target);
        const { rows } = await this.db.execute(sql `SELECT content_json FROM page_documents WHERE page_id = ${id} AND workspace_id = ${actor.workspaceId}`);
        const ids = new Set(body.blockIds);
        const blocks = (rows[0]?.content_json.content ?? []).filter((b) => ids.has(String(b.attrs?.blockId ?? '')));
        if (!blocks.length)
            throw new DomainError('VALIDATION_FAILED', '옮길 블록을 찾을 수 없습니다 (저장 전일 수 있습니다)');
        const t = await this.collab.send(target, {
            type: 'append_blocks',
            // 원본 페이지의 첨부는 옮겨 가도 된다 (그 밖은 collab이 actor 기준으로 거른다)
            payload: {
                blocks: blocks,
                allowFileIds: await attachedFileIds(this.db, actor.workspaceId, id),
            },
            actorId: actor.userId,
            reason: 'move_blocks',
        });
        const s = await this.collab.send(id, {
            type: 'remove_blocks',
            payload: { blockIds: blocks.map((b) => String(b.attrs.blockId)) },
            actorId: actor.userId,
            reason: 'move_blocks',
        });
        return {
            targetPageId: target,
            moved: blocks.length,
            sourceDocVersion: s.docVersion,
            targetDocVersion: t.docVersion,
        };
    }
    /** 페이지 위치에 있는 사람 (worker 복제용) */
    async getRow(ws, id) {
        return getPage(this.db, ws, id);
    }
};
PagesService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(UserRefs)),
    __param(4, Inject(CollabCommandClient)),
    __param(5, Inject(PROCESSOR)),
    __param(6, Inject(CONFIG)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        UserRefs,
        CollabCommandClient, Object, Object])
], PagesService);
export { PagesService };
//# sourceMappingURL=pages.service.js.map