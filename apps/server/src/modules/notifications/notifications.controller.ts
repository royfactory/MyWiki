import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query } from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  NotificationListQuery,
  NotificationListResponse,
  NotificationSettings,
  ReadNotificationsBody,
  ReadNotificationsResponse,
  UnreadCountResponse,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { emailSetting } from '../../jobs/email.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { UserRefs } from '../users/user-refs.js';
import { toNotificationDtos, type NotificationRow } from './notify.js';

const encodeCursor = (r: NotificationRow) =>
  Buffer.from(JSON.stringify([iso(r.updated_at), r.id])).toString('base64url');
function decodeCursor(c: string | undefined): [string, string] | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(v) &&
      typeof v[0] === 'string' &&
      typeof v[1] === 'string' &&
      !Number.isNaN(Date.parse(v[0]))
    )
      return [v[0], v[1]];
  } catch {
    /* 아래 */
  }
  throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
}

/** NOTI-01·03 알림함 (본인 데이터) */
@Controller()
export class NotificationsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(Publisher) private readonly publisher: Publisher,
  ) {}

  private async unread(a: Actor): Promise<number> {
    const { rows } = await this.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM notifications WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId} AND read_at IS NULL`,
    );
    return rows[0]?.n ?? 0;
  }

  @Perm('self')
  @Get('notifications')
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(NotificationListQuery)) q: z.output<typeof NotificationListQuery>,
  ): Promise<NotificationListResponse> {
    const after = decodeCursor(q.cursor);
    const { rows } = await this.db.execute<NotificationRow>(sql`
      SELECT * FROM notifications WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId}
        ${q.unread ? sql`AND read_at IS NULL` : sql``}
        ${after ? sql`AND (updated_at, id) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``}
       ORDER BY updated_at DESC, id DESC LIMIT ${q.limit + 1}`);
    const page = rows.slice(0, q.limit);
    return respond(NotificationListResponse, {
      items: await toNotificationDtos(this.db, this.perms, this.users, a, page),
      nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!) : null,
      unreadCount: await this.unread(a),
    });
  }

  @Perm('self')
  @Get('notifications/unread-count')
  async unreadCount(@CurrentActor() a: Actor): Promise<UnreadCountResponse> {
    return { count: await this.unread(a) };
  }

  /** NOTI-01 읽음 (ids) · 모두 읽음 (all) → notification.read (본인의 다른 기기) */
  @Perm('self')
  @Post('notifications/read')
  @HttpCode(200)
  async read(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(ReadNotificationsBody)) body: ReadNotificationsBody,
  ): Promise<ReadNotificationsResponse> {
    const ws = a.workspaceId;
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        UPDATE notifications SET read_at = now()
         WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL
           ${'ids' in body ? sql`AND id = ANY(${uuidArray(body.ids)})` : sql``}
        RETURNING id`);
      const { rows: c } = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM notifications WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL`,
      );
      const unreadCount = c[0]?.n ?? 0;
      if (rows.length)
        ev.emit(
          ws,
          'notification.read',
          { kind: 'users', userIds: [a.userId] },
          {
            ids: rows.map((r) => r.id),
            ...('all' in body ? { all: true } : {}),
            unreadCount,
          },
        );
      return { updated: rows.length, unreadCount };
    });
    return respond(ReadNotificationsResponse, { ...result, seq: events[0]?.seq ?? null });
  }

  @Perm('self')
  @Get('me/notification-settings')
  async getSettings(@CurrentActor() a: Actor): Promise<NotificationSettings> {
    const { rows } = await this.db.execute<{ preferences: unknown; settings: unknown }>(sql`
      SELECT u.preferences, w.settings FROM users u, workspaces w WHERE u.id = ${a.userId} AND w.id = ${a.workspaceId}`);
    return { email: emailSetting(rows[0]?.preferences, rows[0]?.settings) };
  }

  @Perm('self')
  @Put('me/notification-settings')
  async putSettings(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(NotificationSettings)) body: NotificationSettings,
  ): Promise<NotificationSettings> {
    await this.db.execute(sql`
      UPDATE users SET preferences = jsonb_set(preferences, '{notifications}', COALESCE(preferences->'notifications', '{}'::jsonb) || ${JSON.stringify({ email: body.email })}::jsonb),
             updated_at = now()
       WHERE id = ${a.userId}`);
    return this.getSettings(a);
  }
}
