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
import { BUILTIN_TEMPLATES } from '@libro/db';
import { ApplyTemplateBody, ApplyTemplateResponse, CreateTemplateBody, TemplateDetailDto, TemplateListQuery, TemplateListResponse, UpdateTemplateBody, workspaceActionAllowed, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CollabCommandClient } from '../../collab/command-client.js';
import { PagesService } from '../pages/pages.service.js';
import { teamspaceAccess } from '../teamspaces/teamspace.repo.js';
import { instantiate, replaceVars, stripForTemplate, templateVars } from './instantiate.js';
import { attachedFileIds, stripUnviewableFiles } from '../files/file-access.js';
/** TPL-01 기본 템플릿을 코드의 정의와 맞춘다 (API 시작 시, 워크스페이스마다). 키 없는 옛 기본 템플릿은 지운다 */
export async function ensureBuiltinTemplates(db) {
    const { rows: wss } = await db.execute(sql `SELECT id FROM workspaces`);
    for (const w of wss) {
        await db.execute(sql `DELETE FROM templates WHERE workspace_id = ${w.id} AND scope = 'builtin' AND builtin_key IS NULL`);
        for (const t of BUILTIN_TEMPLATES)
            for (const locale of ['ko', 'en']) {
                const v = t[locale];
                await db.execute(sql `
          INSERT INTO templates (id, workspace_id, scope, builtin_key, name, description, icon, locale, title, content_json)
          VALUES (${uuidv7()}, ${w.id}, 'builtin', ${t.key}, ${v.name}, ${v.description}, ${JSON.stringify({ type: 'emoji', value: t.icon })}::jsonb,
                  ${locale}, ${v.title}, ${JSON.stringify({ type: 'doc', content: v.blocks })}::jsonb)
          ON CONFLICT (workspace_id, builtin_key, locale) WHERE scope = 'builtin'
          DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, icon = EXCLUDED.icon, title = EXCLUDED.title,
                        content_json = EXCLUDED.content_json, updated_at = now()
          WHERE (templates.name, templates.description, templates.title, templates.content_json, templates.icon)
                IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.description, EXCLUDED.title, EXCLUDED.content_json, EXCLUDED.icon)`);
            }
    }
}
/** 문서에 글자·이미지 같은 내용이 없는가 (빈 문단만) */
export function isEmptyDoc(json) {
    const blocks = json?.content ?? [];
    return blocks.every((b) => b.type === 'paragraph' && !(b.content ?? []).length);
}
/** TPL-01·02 템플릿 (04 §9.2) */
let TemplatesController = class TemplatesController {
    db;
    perms;
    pages;
    collab;
    constructor(db, perms, pages, collab) {
        this.db = db;
        this.perms = perms;
        this.pages = pages;
        this.collab = collab;
    }
    isAdmin = (a) => workspaceActionAllowed('template.manage_workspace', { workspaceRole: a.workspaceRole });
    async canManage(a, t) {
        switch (t.scope) {
            case 'builtin':
                return false;
            case 'user':
                return t.owner_user_id === a.userId;
            case 'workspace':
                return this.isAdmin(a) || t.created_by === a.userId;
            case 'teamspace': {
                if (t.created_by === a.userId || this.isAdmin(a))
                    return true;
                const subj = await this.perms.subjects(a);
                return subj.teamspaces[t.teamspace_id] === 'owner';
            }
        }
    }
    async dto(a, t) {
        return {
            id: t.id,
            scope: t.scope,
            teamspaceId: t.teamspace_id,
            name: t.name,
            description: t.description,
            icon: t.icon,
            locale: t.locale,
            title: t.title,
            canManage: await this.canManage(a, t),
            updatedAt: iso(t.updated_at),
        };
    }
    /** 볼 수 있는 템플릿 조건: builtin·workspace·내가 멤버인 팀스페이스·내 것 */
    async visible(a) {
        const subj = await this.perms.subjects(a);
        const ts = Object.keys(subj.teamspaces);
        return sql `(scope IN ('builtin', 'workspace')
      OR (scope = 'teamspace' AND teamspace_id = ANY(${`{${ts.join(',')}}`}::uuid[])
          AND teamspace_id IN (SELECT id FROM teamspaces WHERE deleted_at IS NULL))
      OR (scope = 'user' AND owner_user_id = ${a.userId}))`;
    }
    async row(a, id) {
        const { rows } = await this.db.execute(sql `
      SELECT * FROM templates WHERE workspace_id = ${a.workspaceId} AND id = ${id} AND ${await this.visible(a)}`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        return rows[0];
    }
    async list(a, q) {
        let locale = q.locale;
        if (!locale) {
            const { rows } = await this.db.execute(sql `SELECT locale FROM users WHERE id = ${a.userId}`);
            locale = rows[0]?.locale ?? 'ko';
        }
        const { rows } = await this.db.execute(sql `
      SELECT * FROM templates WHERE workspace_id = ${a.workspaceId} AND ${await this.visible(a)}
         AND (scope <> 'builtin' OR locale = ${locale})
         ${q.scope !== 'all' ? sql `AND scope = ${q.scope}` : sql ``}
         ${q.teamspaceId ? sql `AND teamspace_id = ${q.teamspaceId}` : sql ``}
       ORDER BY CASE scope WHEN 'builtin' THEN 0 WHEN 'workspace' THEN 1 WHEN 'teamspace' THEN 2 ELSE 3 END,
                array_position(${`{${BUILTIN_TEMPLATES.map((t) => t.key).join(',')}}`}::text[], builtin_key), lower(name)
       LIMIT 500`);
        const items = [];
        for (const r of rows)
            items.push(await this.dto(a, r));
        return respond(TemplateListResponse, { items });
    }
    async get(a, id) {
        const t = await this.row(a, id);
        return respond(TemplateDetailDto, {
            ...(await this.dto(a, t)),
            contentJson: t.content_json,
        });
    }
    /** 페이지를 템플릿으로 저장 (그 시점 복사본) */
    async create(a, body) {
        const ws = a.workspaceId;
        if (body.scope === 'workspace' && !this.isAdmin(a))
            throw new DomainError('FORBIDDEN');
        if (body.scope === 'teamspace') {
            const acc = await teamspaceAccess(this.db, this.perms, a, body.teamspaceId);
            if (!acc.myRole)
                throw new DomainError('FORBIDDEN');
        }
        const { rows: src } = await this.db.execute(sql `
      SELECT p.title, p.icon, p.kind, d.content_json FROM pages p LEFT JOIN page_documents d ON d.page_id = p.id
       WHERE p.workspace_id = ${ws} AND p.id = ${body.fromPageId} AND p.deleted_at IS NULL`);
        const s = src[0];
        if (!s)
            throw new DomainError('NOT_FOUND');
        if (s.kind !== 'page')
            throw new DomainError('VALIDATION_FAILED', '일반 페이지만 템플릿으로 저장할 수 있습니다');
        const id = uuidv7();
        // M3·M4 보안 높음 1: 저장하는 사람이 볼 수 없는 파일은 템플릿에 넣지 않는다
        const content = await stripUnviewableFiles(this.db, this.perms, a, s.content_json ?? { type: 'doc', content: [{ type: 'paragraph' }] });
        await this.db.execute(sql `
      INSERT INTO templates (id, workspace_id, scope, teamspace_id, owner_user_id, name, description, icon, title, content_json, source_page_id, created_by)
      VALUES (${id}, ${ws}, ${body.scope}, ${body.teamspaceId ?? null}, ${body.scope === 'user' ? a.userId : null}, ${body.name},
              ${body.description ?? null}, ${s.icon ? JSON.stringify(s.icon) : null}::jsonb, ${s.title},
              ${JSON.stringify(stripForTemplate(content))}::jsonb,
              ${body.fromPageId}, ${a.userId})`);
        return this.get(a, id);
    }
    async update(a, id, body) {
        const t = await this.row(a, id);
        if (!(await this.canManage(a, t)))
            throw new DomainError('FORBIDDEN');
        const set = [sql `updated_at = now()`];
        if (body.name !== undefined)
            set.push(sql `name = ${body.name}`);
        if (body.description !== undefined)
            set.push(sql `description = ${body.description}`);
        if (body.icon !== undefined)
            set.push(sql `icon = ${body.icon ? JSON.stringify(body.icon) : null}::jsonb`);
        await this.db.execute(sql `UPDATE templates SET ${sql.join(set, sql `, `)} WHERE id = ${id}`);
        return this.get(a, id);
    }
    async remove(a, id) {
        const t = await this.row(a, id);
        if (!(await this.canManage(a, t)))
            throw new DomainError('FORBIDDEN');
        await this.db.execute(sql `DELETE FROM templates WHERE id = ${id}`);
    }
    /** 적용: 빈 페이지면 채우고, 아니면 그 아래 새 페이지. 위치를 주면 거기 새 페이지 */
    async apply(a, id, body) {
        const t = await this.row(a, id);
        if (body.pageId) {
            const pageId = body.pageId;
            await this.perms.assert(a, 'page.edit', pageId);
            const { rows } = await this.db.execute(sql `
        SELECT p.title, p.icon, p.kind, d.content_json FROM pages p LEFT JOIN page_documents d ON d.page_id = p.id
         WHERE p.workspace_id = ${a.workspaceId} AND p.id = ${pageId}`);
            const p = rows[0];
            if (p.kind === 'page' && !p.title.trim() && isEmptyDoc(p.content_json)) {
                const vars = await templateVars(this.db, a);
                // 템플릿 원본 페이지에 첨부된 파일만 적용하는 사람이 볼 수 없어도 허용 (그 밖은 collab이 노드째 지운다)
                const sourceFiles = await attachedFileIds(this.db, a.workspaceId, t.source_page_id);
                const r = await this.collab.send(pageId, {
                    type: 'replace_content',
                    payload: {
                        contentJson: instantiate(await stripUnviewableFiles(this.db, this.perms, a, t.content_json, sourceFiles), vars),
                        title: replaceVars(t.title, vars),
                        allowFileIds: sourceFiles,
                    },
                    actorId: a.userId,
                    reason: 'template',
                });
                if (t.icon && !p.icon)
                    await this.pages.update(a, pageId, { icon: t.icon });
                return respond(ApplyTemplateResponse, { mode: 'filled', pageId, docVersion: r.docVersion });
            }
            const created = await this.pages.create(a, { parentId: pageId, templateId: id });
            return respond(ApplyTemplateResponse, { mode: 'created', created });
        }
        const created = await this.pages.create(a, {
            ...(body.parentId
                ? { parentId: body.parentId }
                : body.teamspaceId
                    ? { teamspaceId: body.teamspaceId }
                    : { private: true }),
            templateId: id,
        });
        return respond(ApplyTemplateResponse, { mode: 'created', created });
    }
};
__decorate([
    Perm('member'),
    Get(),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(TemplateListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "list", null);
__decorate([
    Perm('member'),
    Get(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "get", null);
__decorate([
    Perm('template.save', { page: 'body.fromPageId' }),
    WriteLimit('template-write'),
    Post(),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateTemplateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "create", null);
__decorate([
    Perm('member'),
    WriteLimit('template-write'),
    Patch(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateTemplateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "update", null);
__decorate([
    Perm('member'),
    WriteLimit('template-write'),
    Delete(':id'),
    HttpCode(204),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "remove", null);
__decorate([
    Perm('member'),
    WriteLimit('template-apply'),
    Post(':id/apply'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(ApplyTemplateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], TemplatesController.prototype, "apply", null);
TemplatesController = __decorate([
    Controller('templates'),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(PagesService)),
    __param(3, Inject(CollabCommandClient)),
    __metadata("design:paramtypes", [Object, PermissionService,
        PagesService,
        CollabCommandClient])
], TemplatesController);
export { TemplatesController };
//# sourceMappingURL=templates.controller.js.map