import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import {
  AdminWorkspaceDto,
  AVATAR_MIME_TYPES,
  EditableWorkspaceSettings,
  UpdateAdminWorkspaceBody,
  WorkspaceLogoQuery,
  WorkspaceSettings,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import type { z } from 'zod';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB, SIGNER, STORAGE } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import type { UrlSigner } from '../../common/security/url-signer.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { LOGO_SIZE, workspaceLogoUrl } from './logo.js';

/** ADM-03 워크스페이스 설정 (이름·로고·팀스페이스 생성 권한·파일 상한·휴지통 기간·검토 주기·이메일 기본값) */
@Controller()
export class AdminWorkspaceController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(SIGNER) private readonly signer: UrlSigner,
  ) {}

  private async load(ws: string) {
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      slug: string;
      logo_key: string | null;
      settings: unknown;
    }>(sql`SELECT id, name, slug, logo_key, settings FROM workspaces WHERE id = ${ws}`);
    if (!rows[0]) throw new DomainError('NOT_FOUND');
    return rows[0];
  }

  private async dto(ws: string): Promise<AdminWorkspaceDto> {
    const w = await this.load(ws);
    return respond(AdminWorkspaceDto, {
      id: w.id,
      name: w.name,
      slug: w.slug,
      logoUrl: workspaceLogoUrl(this.signer, w.id, w.logo_key),
      settings: EditableWorkspaceSettings.parse(WorkspaceSettings.parse(w.settings ?? {})),
    });
  }

  @Perm('workspace.manage')
  @Get('admin/workspace')
  async get(@CurrentActor() a: Actor): Promise<AdminWorkspaceDto> {
    return this.dto(a.workspaceId);
  }

  /** 바뀐 값만 저장·감사 로그 (workspace.settings_changed {before, after}) */
  @Perm('workspace.manage')
  @Patch('admin/workspace')
  async update(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(UpdateAdminWorkspaceBody)) body: UpdateAdminWorkspaceBody,
  ): Promise<AdminWorkspaceDto> {
    await rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
    const ws = a.workspaceId;
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ name: string; settings: Record<string, unknown> | null }>(
        sql`SELECT name, settings FROM workspaces WHERE id = ${ws} FOR UPDATE`,
      );
      const cur = rows[0];
      if (!cur) throw new DomainError('NOT_FOUND');
      const raw = { ...(cur.settings ?? {}) };
      const effective = WorkspaceSettings.parse(raw);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(body.settings ?? {})) {
        if (v === undefined) continue;
        const prev = effective[k as keyof typeof effective];
        if (prev !== v) {
          before[k] = prev;
          after[k] = v;
        }
        raw[k] = v;
      }
      if (body.name !== undefined && body.name !== cur.name) {
        before.name = cur.name;
        after.name = body.name;
      }
      if (!Object.keys(after).length) return;
      WorkspaceSettings.parse(raw);
      await tx.execute(sql`
        UPDATE workspaces SET settings = ${JSON.stringify(raw)}::jsonb${body.name !== undefined ? sql`, name = ${body.name}` : sql``}
         WHERE id = ${ws}`);
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'workspace.settings_changed',
        targetType: 'workspace',
        targetId: ws,
        data: { before, after },
      });
    });
    return this.dto(ws);
  }

  /** 본문 = 이미지 바이트 (image/jpeg|png|webp, 5MB). 256px 정사각 webp로 저장 */
  @Perm('workspace.manage')
  @Put('admin/workspace/logo')
  async putLogo(@CurrentActor() a: Actor, @Body() body: unknown): Promise<AdminWorkspaceDto> {
    await rateLimit(this.conn.redis, 'logo', a.userId, 10, 3600);
    if (!Buffer.isBuffer(body) || body.length === 0) throw new DomainError('FILE_TYPE_NOT_ALLOWED');
    const type = await fileTypeFromBuffer(body);
    if (!type || !(AVATAR_MIME_TYPES as readonly string[]).includes(type.mime))
      throw new DomainError('FILE_TYPE_NOT_ALLOWED');
    const ws = a.workspaceId;
    const base = `workspace-logos/${ws}/${randomUUID()}`;
    let out: Buffer;
    try {
      out = await sharp(body, { failOn: 'error', limitInputPixels: 50_000_000 })
        .rotate()
        .resize(LOGO_SIZE, LOGO_SIZE, { fit: 'cover', position: 'attention' })
        .webp({ quality: 90 })
        .toBuffer();
    } catch {
      throw new DomainError('FILE_TYPE_NOT_ALLOWED', '이미지를 읽을 수 없습니다');
    }
    await this.storage.put(`${base}/${LOGO_SIZE}.webp`, out, 'image/webp');
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE workspaces SET logo_key = ${base} WHERE id = ${ws}`);
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'workspace.logo_changed',
        targetType: 'workspace',
        targetId: ws,
        data: { removed: false },
      });
    });
    return this.dto(ws);
  }

  @Perm('workspace.manage')
  @Delete('admin/workspace/logo')
  async deleteLogo(@CurrentActor() a: Actor): Promise<AdminWorkspaceDto> {
    const ws = a.workspaceId;
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE workspaces SET logo_key = NULL WHERE id = ${ws}`);
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'workspace.logo_changed',
        targetType: 'workspace',
        targetId: ws,
        data: { removed: true },
      });
    });
    return this.dto(ws);
  }

  /** 서명된 로고 경로 → 302 (쿠키·헤더 없이 <img src>) */
  @Public()
  @Get('workspaces/:id/logo')
  async raw(
    @Param('id') id: string,
    @Query(new ZodPipe(WorkspaceLogoQuery)) q: z.output<typeof WorkspaceLogoQuery>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(id) || !this.signer.verify(['logo', id, q.v], q.exp, q.sig))
      throw new DomainError('NOT_FOUND');
    const { rows } = await this.db.execute<{ logo_key: string | null }>(
      sql`SELECT logo_key FROM workspaces WHERE id = ${id}`,
    );
    const key = rows[0]?.logo_key;
    if (!key || key.split('/').at(-1) !== q.v) throw new DomainError('NOT_FOUND');
    const to = this.signer.storageUrl(
      await this.storage.presignGet(`${key}/${LOGO_SIZE}.webp`, {
        ttlSec: 3600,
        inline: true,
        contentType: 'image/webp',
      }),
    );
    reply
      .header('cache-control', 'private, max-age=600')
      .header('referrer-policy', 'no-referrer')
      .redirect(to, 302);
  }
}
