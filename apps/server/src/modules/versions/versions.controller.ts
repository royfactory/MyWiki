import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import {
  CursorQuery,
  RestoreVersionResponse,
  VersionDetailDto,
  VersionDiffQuery,
  VersionDiffResponse,
  VersionListResponse,
  type VersionDto,
  type VersionReason,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { audit } from '../../common/audit.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CollabCommandClient } from '../../collab/command-client.js';
import { versionFileIds } from '../files/file-access.js';
import { UserRefs } from '../users/user-refs.js';
import { diffDocuments } from './diff.js';
import { snapshotPage } from './snapshot.js';

type VersionRow = {
  id: string;
  page_id: string;
  workspace_id: string;
  title: string;
  reason: VersionReason;
  editors: string[];
  content_json: JSONContent;
  created_at: Date | string;
};

/** VER-01~03 (04 §6.5) */
@Controller()
export class VersionsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(CollabCommandClient) private readonly collab: CollabCommandClient,
  ) {}

  private async dto(ws: string, rows: VersionRow[]): Promise<VersionDto[]> {
    const refs = await this.users.load(
      ws,
      rows.flatMap((r) => r.editors),
    );
    return rows.map((r) => ({
      id: r.id,
      pageId: r.page_id,
      title: r.title,
      reason: r.reason,
      editors: r.editors.map((e) => refs.get(e)).filter((x): x is NonNullable<typeof x> => !!x),
      createdAt: iso(r.created_at),
    }));
  }

  /** 버전 하나 (그 페이지 version.read, 못 보면 404) */
  private async version(
    a: Actor,
    id: string,
    action: 'version.read' | 'version.restore' = 'version.read',
  ): Promise<VersionRow> {
    const { rows } = await this.db.execute<VersionRow>(sql`
      SELECT id, page_id, workspace_id, title, reason, editors, content_json, created_at FROM page_versions WHERE workspace_id = ${a.workspaceId} AND id = ${id}`);
    if (!rows[0]) throw new DomainError('NOT_FOUND');
    await this.perms.assert(a, action, rows[0].page_id);
    return rows[0];
  }

  @Perm('version.read', { page: 'params.id' })
  @Get('pages/:id/versions')
  async list(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(CursorQuery)) q: z.output<typeof CursorQuery>,
  ): Promise<VersionListResponse> {
    const before = q.cursor ? Buffer.from(q.cursor, 'base64url').toString('utf8') : null;
    const { rows } = await this.db.execute<VersionRow>(sql`
      SELECT id, page_id, workspace_id, title, reason, editors, '{}'::jsonb AS content_json, created_at FROM page_versions
       WHERE workspace_id = ${a.workspaceId} AND page_id = ${id} ${before ? sql`AND id < ${before}::uuid` : sql``}
       ORDER BY id DESC LIMIT ${q.limit + 1}`);
    const page = rows.slice(0, q.limit);
    return respond(VersionListResponse, {
      items: await this.dto(a.workspaceId, page),
      nextCursor: rows.length > q.limit ? Buffer.from(page.at(-1)!.id).toString('base64url') : null,
    });
  }

  @Perm('member')
  @Get('versions/:id')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VersionDetailDto> {
    const v = await this.version(a, id);
    const [d] = await this.dto(a.workspaceId, [v]);
    return respond(VersionDetailDto, {
      ...d!,
      contentJson: v.content_json as VersionDetailDto['contentJson'],
    });
  }

  /** VER-03 against = current(지금 본문) 또는 같은 페이지의 다른 버전 ID */
  @Perm('member')
  @Get('versions/:id/diff')
  async diff(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(VersionDiffQuery)) q: z.output<typeof VersionDiffQuery>,
  ): Promise<VersionDiffResponse> {
    const v = await this.version(a, id);
    let newer: JSONContent;
    if (q.against === 'current') {
      const { rows } = await this.db.execute<{ content_json: JSONContent }>(
        sql`SELECT content_json FROM page_documents WHERE workspace_id = ${a.workspaceId} AND page_id = ${v.page_id}`,
      );
      newer = rows[0]?.content_json ?? { type: 'doc', content: [] };
    } else {
      if (!/^[0-9a-f-]{36}$/i.test(q.against))
        throw new DomainError('VALIDATION_FAILED', 'against가 올바르지 않습니다');
      const other = await this.version(a, q.against);
      if (other.page_id !== v.page_id)
        throw new DomainError('VALIDATION_FAILED', '같은 페이지의 버전만 비교합니다');
      newer = other.content_json;
    }
    return respond(VersionDiffResponse, {
      from: v.id,
      to: q.against,
      blocks: diffDocuments(v.content_json, newer),
    });
  }

  /** VER-02 현재를 before_restore 스냅샷으로 남기고 본문·제목을 collab 내부 명령으로 바꾼다 (version.restore, 잠금 불가) */
  @Perm('member')
  @WriteLimit('version-restore')
  @Post('versions/:id/restore')
  @HttpCode(200)
  async restore(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<RestoreVersionResponse> {
    const v = await this.version(a, id, 'version.restore');
    const snapshotId = await snapshotPage(this.db, a.workspaceId, v.page_id, 'before_restore', [
      a.userId,
    ]);
    const r = await this.collab.send(v.page_id, {
      type: 'replace_content',
      // M3·M4 보안 높음 1: 그 버전이 참조하던 첨부(이 페이지의 옛 첨부)만 허용, 그 밖의 fileId는 collab이 지운다
      payload: {
        contentJson: v.content_json as never,
        title: v.title,
        allowFileIds: await versionFileIds(this.db, v.id),
      },
      actorId: a.userId,
      reason: 'restore',
      versionId: v.id,
    });
    // VRF-01 활동 기록: 본문은 collab이 한 트랜잭션으로 바꾸므로 성공한 뒤 남긴다 (실패하면 기록하지 않는다)
    await audit(this.db, {
      workspaceId: a.workspaceId,
      actorId: a.userId,
      action: 'page.version_restored',
      targetType: 'page',
      targetId: v.page_id,
      data: { versionId: v.id, snapshotId },
    });
    return respond(RestoreVersionResponse, { docVersion: r.docVersion, snapshotId });
  }
}
