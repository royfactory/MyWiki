import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { Database, DbOrTx } from '@libro/db';
import { BUILTIN_TEMPLATES } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import {
  ApplyTemplateBody,
  ApplyTemplateResponse,
  CreateTemplateBody,
  TemplateDetailDto,
  TemplateListQuery,
  TemplateListResponse,
  TemplateDto,
  UpdateTemplateBody,
  workspaceActionAllowed,
  type PageIcon,
  type TemplateScope,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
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

type TemplateRow = {
  id: string;
  scope: TemplateScope;
  teamspace_id: string | null;
  owner_user_id: string | null;
  name: string;
  description: string | null;
  icon: PageIcon | null;
  locale: 'ko' | 'en' | null;
  title: string;
  content_json: JSONContent;
  source_page_id: string | null;
  created_by: string | null;
  updated_at: Date | string;
};

/** TPL-01 기본 템플릿을 코드의 정의와 맞춘다 (API 시작 시, 워크스페이스마다). 키 없는 옛 기본 템플릿은 지운다 */
export async function ensureBuiltinTemplates(db: DbOrTx): Promise<void> {
  const { rows: wss } = await db.execute<{ id: string }>(sql`SELECT id FROM workspaces`);
  for (const w of wss) {
    await db.execute(
      sql`DELETE FROM templates WHERE workspace_id = ${w.id} AND scope = 'builtin' AND builtin_key IS NULL`,
    );
    for (const t of BUILTIN_TEMPLATES)
      for (const locale of ['ko', 'en'] as const) {
        const v = t[locale];
        await db.execute(sql`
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
export function isEmptyDoc(json: JSONContent | null | undefined): boolean {
  const blocks = json?.content ?? [];
  return blocks.every((b) => b.type === 'paragraph' && !(b.content ?? []).length);
}

/** TPL-01·02 템플릿 (04 §9.2) */
@Controller('templates')
export class TemplatesController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(PagesService) private readonly pages: PagesService,
    @Inject(CollabCommandClient) private readonly collab: CollabCommandClient,
  ) {}

  private isAdmin = (a: Actor) =>
    workspaceActionAllowed('template.manage_workspace', { workspaceRole: a.workspaceRole });

  private async canManage(a: Actor, t: TemplateRow): Promise<boolean> {
    switch (t.scope) {
      case 'builtin':
        return false;
      case 'user':
        return t.owner_user_id === a.userId;
      case 'workspace':
        return this.isAdmin(a) || t.created_by === a.userId;
      case 'teamspace': {
        if (t.created_by === a.userId || this.isAdmin(a)) return true;
        const subj = await this.perms.subjects(a);
        return subj.teamspaces[t.teamspace_id!] === 'owner';
      }
    }
  }

  private async dto(a: Actor, t: TemplateRow): Promise<TemplateDto> {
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
  private async visible(a: Actor) {
    const subj = await this.perms.subjects(a);
    const ts = Object.keys(subj.teamspaces);
    return sql`(scope IN ('builtin', 'workspace')
      OR (scope = 'teamspace' AND teamspace_id = ANY(${`{${ts.join(',')}}`}::uuid[])
          AND teamspace_id IN (SELECT id FROM teamspaces WHERE workspace_id = ${a.workspaceId} AND deleted_at IS NULL))
      OR (scope = 'user' AND owner_user_id = ${a.userId}))`;
  }

  private async row(a: Actor, id: string): Promise<TemplateRow> {
    const { rows } = await this.db.execute<TemplateRow>(sql`
      SELECT * FROM templates WHERE workspace_id = ${a.workspaceId} AND id = ${id} AND ${await this.visible(a)}`);
    if (!rows[0]) throw new DomainError('NOT_FOUND');
    return rows[0];
  }

  @Perm('member')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(TemplateListQuery)) q: z.output<typeof TemplateListQuery>,
  ): Promise<TemplateListResponse> {
    let locale = q.locale;
    if (!locale) {
      const { rows } = await this.db.execute<{ locale: 'ko' | 'en' | null }>(
        sql`SELECT locale FROM users WHERE id = ${a.userId}`,
      );
      locale = rows[0]?.locale ?? 'ko';
    }
    const { rows } = await this.db.execute<TemplateRow>(sql`
      SELECT * FROM templates WHERE workspace_id = ${a.workspaceId} AND ${await this.visible(a)}
         AND (scope <> 'builtin' OR locale = ${locale})
         ${q.scope !== 'all' ? sql`AND scope = ${q.scope}` : sql``}
         ${q.teamspaceId ? sql`AND teamspace_id = ${q.teamspaceId}` : sql``}
       ORDER BY CASE scope WHEN 'builtin' THEN 0 WHEN 'workspace' THEN 1 WHEN 'teamspace' THEN 2 ELSE 3 END,
                array_position(${`{${BUILTIN_TEMPLATES.map((t) => t.key).join(',')}}`}::text[], builtin_key), lower(name)
       LIMIT 500`);
    const items: TemplateDto[] = [];
    for (const r of rows) items.push(await this.dto(a, r));
    return respond(TemplateListResponse, { items });
  }

  @Perm('member')
  @Get(':id')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TemplateDetailDto> {
    const t = await this.row(a, id);
    return respond(TemplateDetailDto, {
      ...(await this.dto(a, t)),
      contentJson: t.content_json as TemplateDetailDto['contentJson'],
    });
  }

  /** 페이지를 템플릿으로 저장 (그 시점 복사본) */
  @Perm('template.save', { page: 'body.fromPageId' })
  @WriteLimit('template-write')
  @Post()
  async create(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateTemplateBody)) body: CreateTemplateBody,
  ): Promise<TemplateDetailDto> {
    const ws = a.workspaceId;
    if (body.scope === 'workspace' && !this.isAdmin(a)) throw new DomainError('FORBIDDEN');
    if (body.scope === 'teamspace') {
      const acc = await teamspaceAccess(this.db, this.perms, a, body.teamspaceId!);
      if (!acc.myRole) throw new DomainError('FORBIDDEN');
    }
    const { rows: src } = await this.db.execute<{
      title: string;
      icon: PageIcon | null;
      content_json: JSONContent | null;
      kind: string;
    }>(sql`
      SELECT p.title, p.icon, p.kind, d.content_json FROM pages p LEFT JOIN page_documents d ON d.page_id = p.id
       WHERE p.workspace_id = ${ws} AND p.id = ${body.fromPageId} AND p.deleted_at IS NULL`);
    const s = src[0];
    if (!s) throw new DomainError('NOT_FOUND');
    if (s.kind !== 'page')
      throw new DomainError('VALIDATION_FAILED', '일반 페이지만 템플릿으로 저장할 수 있습니다');
    const id = uuidv7();
    // M3·M4 보안 높음 1: 저장하는 사람이 볼 수 없는 파일은 템플릿에 넣지 않는다
    const content = await stripUnviewableFiles(
      this.db,
      this.perms,
      a,
      s.content_json ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    );
    await this.db.execute(sql`
      INSERT INTO templates (id, workspace_id, scope, teamspace_id, owner_user_id, name, description, icon, title, content_json, source_page_id, created_by)
      VALUES (${id}, ${ws}, ${body.scope}, ${body.teamspaceId ?? null}, ${body.scope === 'user' ? a.userId : null}, ${body.name},
              ${body.description ?? null}, ${s.icon ? JSON.stringify(s.icon) : null}::jsonb, ${s.title},
              ${JSON.stringify(stripForTemplate(content))}::jsonb,
              ${body.fromPageId}, ${a.userId})`);
    return this.get(a, id);
  }

  @Perm('member')
  @WriteLimit('template-write')
  @Patch(':id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateTemplateBody)) body: UpdateTemplateBody,
  ): Promise<TemplateDetailDto> {
    const t = await this.row(a, id);
    if (!(await this.canManage(a, t))) throw new DomainError('FORBIDDEN');
    const set = [sql`updated_at = now()`];
    if (body.name !== undefined) set.push(sql`name = ${body.name}`);
    if (body.description !== undefined) set.push(sql`description = ${body.description}`);
    if (body.icon !== undefined)
      set.push(sql`icon = ${body.icon ? JSON.stringify(body.icon) : null}::jsonb`);
    await this.db.execute(
      sql`UPDATE templates SET ${sql.join(set, sql`, `)} WHERE workspace_id = ${a.workspaceId} AND id = ${id}`,
    );
    return this.get(a, id);
  }

  @Perm('member')
  @WriteLimit('template-write')
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const t = await this.row(a, id);
    if (!(await this.canManage(a, t))) throw new DomainError('FORBIDDEN');
    await this.db.execute(
      sql`DELETE FROM templates WHERE workspace_id = ${a.workspaceId} AND id = ${id}`,
    );
  }

  /** 적용: 빈 페이지면 채우고, 아니면 그 아래 새 페이지. 위치를 주면 거기 새 페이지 */
  @Perm('member')
  @WriteLimit('template-apply')
  @Post(':id/apply')
  @HttpCode(200)
  async apply(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ApplyTemplateBody)) body: ApplyTemplateBody,
  ): Promise<ApplyTemplateResponse> {
    const t = await this.row(a, id);
    if (body.pageId) {
      const pageId = body.pageId;
      await this.perms.assert(a, 'page.edit', pageId);
      const { rows } = await this.db.execute<{
        title: string;
        icon: PageIcon | null;
        kind: string;
        content_json: JSONContent | null;
      }>(sql`
        SELECT p.title, p.icon, p.kind, d.content_json FROM pages p LEFT JOIN page_documents d ON d.page_id = p.id
         WHERE p.workspace_id = ${a.workspaceId} AND p.id = ${pageId}`);
      const p = rows[0]!;
      if (p.kind === 'page' && !p.title.trim() && isEmptyDoc(p.content_json)) {
        const vars = await templateVars(this.db, a);
        // 템플릿 원본 페이지에 첨부된 파일만 적용하는 사람이 볼 수 없어도 허용 (그 밖은 collab이 노드째 지운다)
        const sourceFiles = await attachedFileIds(this.db, a.workspaceId, t.source_page_id);
        const r = await this.collab.send(pageId, {
          type: 'replace_content',
          payload: {
            contentJson: instantiate(
              await stripUnviewableFiles(this.db, this.perms, a, t.content_json, sourceFiles),
              vars,
            ) as never,
            title: replaceVars(t.title, vars),
            allowFileIds: sourceFiles,
          },
          actorId: a.userId,
          reason: 'template',
        });
        if (t.icon && !p.icon) await this.pages.update(a, pageId, { icon: t.icon });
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
}
