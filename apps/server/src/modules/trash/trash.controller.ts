import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import {
  PurgeTrashResponse,
  RestoreTrashResponse,
  TrashListQuery,
  TrashListResponse,
  TrashPageDto,
  WorkspaceSettings,
  type PagePlacement,
  type TrashItem,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { audit } from '../../common/audit.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, LOGGER, STORAGE } from '../../common/infra/tokens.js';
import type { Logger } from '../../common/infra/logger.js';
import { PermissionService, visibleClause } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import {
  getPage,
  sortKeyFor,
  toTreeItem,
  toTreeItemEvent,
  type PageRow,
} from '../pages/page.repo.js';
import { rewriteSubtree } from '../pages/tree-ops.js';
import { getTeamspace } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
import { purgeTrashRoot } from './purge.js';

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** VER-04 휴지통 (04 §9.2) */
@Controller('trash')
export class TrashController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(Publisher) private readonly publisher: Publisher,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private async items(a: Actor, rows: PageRow[]): Promise<TrashItem[]> {
    const ws = a.workspaceId;
    const { rows: w } = await this.db.execute<{ settings: unknown }>(
      sql`SELECT settings FROM workspaces WHERE id = ${ws}`,
    );
    const days = WorkspaceSettings.parse(w[0]?.settings ?? {}).trashDays;
    const refs = await this.users.load(
      ws,
      rows.map((r) => (r as PageRow & { deleted_by: string | null }).deleted_by),
    );
    const subj = await this.perms.subjects(a);
    const out: TrashItem[] = [];
    for (const r of rows) {
      const { rows: c } = await this.db.execute<{
        n: number;
        by: string | null;
        batch: string | null;
      }>(sql`
        SELECT (SELECT count(*)::int FROM pages x WHERE x.workspace_id = p.workspace_id AND x.trash_batch_id = p.trash_batch_id AND x.id <> p.id) AS n, p.deleted_by AS by, p.trash_batch_id AS batch
          FROM pages p WHERE p.workspace_id = ${ws} AND p.id = ${r.id}`);
      const t = r.teamspace_id ? await getTeamspace(this.db, ws, r.teamspace_id) : null;
      out.push({
        pageId: r.id,
        title: r.title,
        icon: r.icon,
        kind: r.kind,
        descendantCount: c[0]?.n ?? 0,
        teamspace:
          t && (t.visibility === 'open' || subj.teamspaces[t.id])
            ? { id: t.id, name: t.name }
            : null,
        deletedAt: iso(r.deleted_at as Date),
        deletedBy: c[0]?.by ? (refs.get(c[0].by) ?? (await this.users.one(ws, c[0].by))) : null,
        purgeAt: new Date(
          new Date(r.deleted_at as Date).getTime() + days * 86_400_000,
        ).toISOString(),
      });
    }
    return out;
  }

  /** 내가 전체 권한을 가졌던 삭제 묶음의 루트 (trash.read) */
  @Perm('member')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(TrashListQuery)) q: z.output<typeof TrashListQuery>,
  ): Promise<TrashListResponse> {
    const ws = a.workspaceId;
    const before = q.cursor
      ? (JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as [string, string])
      : null;
    const out: PageRow[] = [];
    let cursor = before;
    // 보안 낮음 8: 볼 수 있는 경로(04 §7.3)로 먼저 줄이고, 남은 후보의 can()은 한 번에 (전체 권한은 보기의 부분집합)
    const vis = await this.perms.visibility(a);
    for (let round = 0; round < 10 && out.length < q.limit; round++) {
      const { rows } = await this.db.execute<PageRow & { deleted_by: string | null }>(sql`
        SELECT * FROM pages WHERE workspace_id = ${ws} AND deleted_at IS NOT NULL AND trash_origin IS NOT NULL
          AND ${visibleClause('pages', vis)}
          ${q.q ? sql`AND title ILIKE ${`%${likeEscape(q.q)}%`}` : sql``}
          ${cursor ? sql`AND (deleted_at, id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
         ORDER BY deleted_at DESC, id DESC LIMIT 100`);
      if (!rows.length) {
        cursor = null;
        break;
      }
      const ok = await Promise.all(
        rows.map(async (r) => (await this.perms.can(a, 'trash.read', r.id)).allowed),
      );
      for (const [i, r] of rows.entries()) {
        if (ok[i]) out.push(r);
        cursor = [iso(r.deleted_at as Date), r.id];
        if (out.length >= q.limit) break;
      }
      if (rows.length < 100) {
        if (out.length < q.limit) cursor = null;
        break;
      }
    }
    return respond(TrashListResponse, {
      items: await this.items(a, out),
      nextCursor:
        cursor && out.length >= q.limit
          ? Buffer.from(JSON.stringify(cursor)).toString('base64url')
          : null,
    });
  }

  /** 휴지통 페이지 링크: 배너 + 읽기 전용 본문 */
  @Perm('trash.read', { page: 'params.pageId' })
  @Get(':pageId')
  async get(
    @CurrentActor() a: Actor,
    @Param('pageId', ParseUUIDPipe) id: string,
  ): Promise<TrashPageDto> {
    const row = await getPage(this.db, a.workspaceId, id);
    if (!row) throw new DomainError('NOT_FOUND');
    const [item] = await this.items(a, [row]);
    const { rows } = await this.db.execute<{ content_json: TrashPageDto['contentJson'] }>(
      sql`SELECT content_json FROM page_documents WHERE workspace_id = ${a.workspaceId} AND page_id = ${id}`,
    );
    return respond(TrashPageDto, {
      ...item!,
      contentJson: rows[0]?.content_json ?? { type: 'doc' },
    });
  }

  /** 복원: 원래 부모 → 원래 팀스페이스 최상위 → 내 개인 공간. 하위 묶음도 함께 */
  @Perm('trash.restore', { page: 'params.pageId' })
  @WriteLimit('trash-write')
  @Post(':pageId/restore')
  @HttpCode(200)
  async restore(
    @CurrentActor() a: Actor,
    @Param('pageId', ParseUUIDPipe) id: string,
  ): Promise<RestoreTrashResponse> {
    const ws = a.workspaceId;
    const root = (await getPage(this.db, ws, id))!;
    const { rows: meta } = await this.db.execute<{
      trash_batch_id: string | null;
      trash_origin: { parentId: string | null; teamspaceId: string | null; sortKey: string } | null;
    }>(
      sql`SELECT trash_batch_id, trash_origin FROM pages WHERE workspace_id = ${ws} AND id = ${id}`,
    );
    const batch = meta[0]?.trash_batch_id;
    const origin = meta[0]?.trash_origin;
    // 묶음의 루트가 아니면(하위만 따로 복원) 그 페이지부터 같은 묶음
    let placement: PagePlacement = { parentId: null, teamspaceId: null, ownerUserId: a.userId };
    let restoredToOrigin = false;
    let parentRow: PageRow | null = null;
    const originParent = origin?.parentId ?? root.parent_id;
    // M3·M4 보안 중간 2: 복원 위치에 만들 권한이 있어야 한다. 원래 부모(create_child) → 원래 팀스페이스 최상위
    // (팀스페이스 멤버·보관 아님) → 원래 주인이 나면 내 개인 공간 최상위 → 그 밖은 내 개인 공간
    if (originParent) {
      const p = await getPage(this.db, ws, originParent);
      if (p && !p.deleted_at && (await this.perms.can(a, 'page.create_child', p.id)).allowed) {
        parentRow = p;
        placement = { parentId: p.id, teamspaceId: p.teamspace_id, ownerUserId: p.owner_user_id };
        restoredToOrigin = true;
      }
    }
    if (!parentRow) {
      const tsId = origin?.teamspaceId ?? root.teamspace_id;
      const t = tsId ? await getTeamspace(this.db, ws, tsId) : null;
      const member = t ? !!(await this.perms.subjects(a)).teamspaces[t.id] : false;
      if (t && member && !t.archived_at) {
        placement = { parentId: null, teamspaceId: t.id, ownerUserId: null };
        restoredToOrigin = !originParent;
      } else if (!tsId && root.owner_user_id === a.userId) {
        placement = { parentId: null, teamspaceId: null, ownerUserId: a.userId };
        restoredToOrigin = !originParent;
      }
    }
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      const { rows: restored } = await tx.execute<{ id: string }>(sql`
        UPDATE pages SET deleted_at = NULL, deleted_by = NULL, trash_batch_id = NULL, trash_origin = NULL
         WHERE workspace_id = ${ws} AND (id = ${id} OR (${batch}::uuid IS NOT NULL AND trash_batch_id = ${batch}::uuid AND ${id} = ANY(ancestor_ids)))
         RETURNING id`);
      const sortKey = await sortKeyFor(tx, ws, placement, {}, id);
      await tx.execute(
        sql`UPDATE pages SET parent_id = ${placement.parentId}::uuid, sort_key = ${sortKey} WHERE workspace_id = ${ws} AND id = ${id}`,
      );
      await rewriteSubtree(
        tx,
        ws,
        id,
        parentRow
          ? {
              id: parentRow.id,
              ancestorIds: parentRow.ancestor_ids,
              inheritPath: parentRow.inherit_path,
              boundaryPageId: parentRow.boundary_page_id,
            }
          : null,
        { teamspaceId: placement.teamspaceId, ownerUserId: placement.ownerUserId },
        { includeDeleted: true },
      );
      const ids = restored.map((r) => r.id);
      await tx.execute(
        sql`UPDATE search_docs SET deleted = false WHERE workspace_id = ${ws} AND page_id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
      );
      const row = (await getPage(tx, ws, id))!;
      // VRF-01 활동 기록
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'page.restored',
        targetType: 'page',
        targetId: id,
        data: { count: ids.length, restoredToOrigin, to: placement },
      });
      ev.emit(
        ws,
        'page.restored',
        { kind: 'pages', pageIds: [id] },
        { pageIds: [id], page: toTreeItemEvent(row) },
      );
      return { row, ids };
    });
    await this.perms.changed(ws, { pageIds: result.ids });
    return respond(RestoreTrashResponse, {
      treeItem: toTreeItem(result.row, result.ids.length > 1),
      restoredToOrigin,
      count: result.ids.length,
      seq: events[0]!.seq,
    });
  }

  /** 영구 삭제 (trash.purge): 첨부 정리, tombstone, 감사 로그 */
  @Perm('trash.purge', { page: 'params.pageId' })
  @WriteLimit('trash-write')
  @Delete(':pageId')
  async purge(
    @CurrentActor() a: Actor,
    @Param('pageId', ParseUUIDPipe) id: string,
  ): Promise<PurgeTrashResponse> {
    const r = await purgeTrashRoot(
      {
        db: this.db,
        storage: this.storage,
        publisher: this.publisher,
        logger: this.logger,
        perms: this.perms,
      },
      a.workspaceId,
      id,
      a.userId,
    );
    await this.perms.changed(a.workspaceId, { pageIds: [id] });
    return respond(PurgeTrashResponse, { count: r.count, seq: r.seq ?? 0 });
  }
}
