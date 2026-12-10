import type { Database, DbOrTx } from '@libro/db';
import type {
  NotificationData,
  NotificationDto,
  NotificationType,
  PageIcon,
  PageKind,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { iso, isoOrNull } from '../../common/db/time.js';
import {
  type PermissionService,
  uuidArray,
  type PermSubject,
} from '../../common/permission/permission.service.js';
import type { Publisher } from '../../realtime/publisher/publisher.js';
import type { UserRefs } from '../users/user-refs.js';
import { PROVISIONAL } from '@libro/shared';

// NOTI-01·02 알림 생성(worker)과 표시(API) 공용. 문구는 만들지 않는다(type + data, 웹이 i18n)

/** 같은 페이지·같은 종류는 1시간 안이면 하나로 묶는다 (NOTI-01) */
export const GROUP_WINDOW_SEC = 3600;
/** 묶인 행위자는 이만큼만 저장한다 */
const ACTORS_MAX = 100;
/** 같은 편집 세션에서 같은 사람 멘션은 한 번 (LINK-01) */
const MENTION_SESSION_SEC = 2 * 3600;

export type NotificationRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  type: NotificationType;
  page_id: string | null;
  thread_id: string | null;
  comment_id: string | null;
  actor_ids: string[];
  data: NotificationData;
  read_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

/** 받는 사람 기준으로 DTO를 만든다. 볼 수 없게 된 페이지는 accessible=false, 제목·요약을 뺀다 (NOTI-01) */
export async function toNotificationDtos(
  db: DbOrTx,
  perms: PermissionService,
  users: UserRefs,
  viewer: PermSubject,
  rows: NotificationRow[],
): Promise<NotificationDto[]> {
  const ws = viewer.workspaceId;
  const pageIds = [...new Set(rows.map((r) => r.page_id).filter((x): x is string => !!x))];
  const memo = new Map();
  const visible = new Set<string>();
  const trashed = new Set<string>();
  for (const p of pageIds) {
    if (await perms.pageRole(viewer, p, memo)) visible.add(p);
    else if (await perms.roleIgnoringTrash(viewer, p)) {
      const { rows } = await db.execute(
        sql`SELECT 1 FROM pages WHERE workspace_id = ${ws} AND id = ${p} AND deleted_at IS NOT NULL`,
      );
      if (rows.length) trashed.add(p);
    }
  }
  const { rows: pages } = visible.size
    ? await db.execute<{
        id: string;
        title: string;
        icon: PageIcon | null;
        kind: PageKind;
        teamspace_id: string | null;
        ts_name: string | null;
        ts_icon: string | null;
      }>(sql`
        SELECT p.id, p.title, p.icon, p.kind, p.teamspace_id, t.name AS ts_name, t.icon AS ts_icon
          FROM pages p LEFT JOIN teamspaces t ON t.id = p.teamspace_id
         WHERE p.workspace_id = ${ws} AND p.id = ANY(${uuidArray([...visible])})`)
    : { rows: [] };
  const vis = await perms.visibility(viewer);
  const seeTs = new Set([...vis.memberTeamspaces, ...vis.openTeamspaces]);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const refs = await users.load(
    ws,
    rows.flatMap((r) => r.actor_ids.slice(0, 10)),
  );
  return rows.map((r) => {
    const p = r.page_id ? byId.get(r.page_id) : undefined;
    const accessible = !r.page_id || !!p;
    const data: NotificationData = accessible ? r.data : {};
    return {
      id: r.id,
      type: r.type,
      accessible,
      pageState: !r.page_id
        ? null
        : p
          ? 'visible'
          : trashed.has(r.page_id)
            ? 'trashed'
            : 'inaccessible',
      pageId: r.page_id,
      page: p
        ? {
            id: p.id,
            title: p.title,
            icon: p.icon,
            kind: p.kind,
            teamspace:
              p.teamspace_id && seeTs.has(p.teamspace_id)
                ? { id: p.teamspace_id, name: p.ts_name ?? '', icon: p.ts_icon }
                : null,
          }
        : null,
      threadId: accessible ? r.thread_id : null,
      commentId: accessible ? r.comment_id : null,
      actors: r.actor_ids
        .slice(0, 10)
        .map((a) => refs.get(a))
        .filter((x): x is NonNullable<typeof x> => !!x),
      actorCount: r.actor_ids.length,
      data,
      readAt: isoOrNull(r.read_at),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    };
  });
}

export interface NotifyItem {
  type: NotificationType;
  userId: string;
  pageId: string;
  actorId: string | null;
  threadId?: string | null;
  commentId?: string | null;
  data: NotificationData;
}

/**
 * 받는 사람마다: 활성 멤버·페이지 볼 수 있음(만들 때 권한 확인) → 1시간 묶음 upsert → notification.created(본인).
 * 자기 자신에게는 보내지 않는다. 만든(묶은) 알림 수
 */
export async function deliverNotifications(
  deps: { db: Database; perms: PermissionService; users: UserRefs; publisher: Publisher },
  workspaceId: string,
  items: NotifyItem[],
  opts: { allowWithoutAccess?: boolean } = {},
): Promise<number> {
  let n = 0;
  for (const it of items) {
    if (it.actorId && it.userId === it.actorId) continue;
    const viewer = { userId: it.userId, workspaceId };
    if (!(await deps.perms.userActive(viewer))) continue;
    // 만들 때 권한 확인 (접근 거절 결과처럼 볼 수 없는 사람에게 보내는 것만 예외 — 표시할 때 제목이 빠진다)
    if (!opts.allowWithoutAccess && !(await deps.perms.pageRole(viewer, it.pageId))) continue;
    const groupKey = `${it.type}:${it.pageId}`;
    const { result: row } = await deps.publisher.run(async (tx, ev) => {
      const { rows: existing } = await tx.execute<NotificationRow>(sql`
        SELECT * FROM notifications
         WHERE user_id = ${it.userId} AND workspace_id = ${workspaceId} AND group_key = ${groupKey} AND read_at IS NULL
           AND updated_at > now() - make_interval(secs => ${GROUP_WINDOW_SEC})
         ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`);
      let r: NotificationRow;
      if (existing[0]) {
        const actors = [
          ...new Set([...(it.actorId ? [it.actorId] : []), ...existing[0].actor_ids]),
        ].slice(0, ACTORS_MAX);
        r = (
          await tx.execute<NotificationRow>(sql`
            UPDATE notifications SET actor_ids = ${uuidArray(actors)}, data = ${JSON.stringify(it.data)}::jsonb,
                   thread_id = ${it.threadId ?? null}, comment_id = ${it.commentId ?? null}, updated_at = now(), emailed_at = NULL
             WHERE workspace_id = ${workspaceId} AND id = ${existing[0].id} RETURNING *`)
        ).rows[0]!;
      } else {
        r = (
          await tx.execute<NotificationRow>(sql`
            INSERT INTO notifications (id, workspace_id, user_id, type, page_id, thread_id, comment_id, actor_ids, group_key, data)
            VALUES (${uuidv7()}, ${workspaceId}, ${it.userId}, ${it.type}, ${it.pageId}, ${it.threadId ?? null}, ${it.commentId ?? null},
                    ${uuidArray(it.actorId ? [it.actorId] : [])}, ${groupKey}, ${JSON.stringify(it.data)}::jsonb)
            RETURNING *`)
        ).rows[0]!;
      }
      const [dto] = await toNotificationDtos(tx, deps.perms, deps.users, viewer, [r]);
      ev.emit(
        workspaceId,
        'notification.created',
        { kind: 'users', userIds: [it.userId] },
        { notification: dto! },
      );
      return r;
    });
    void row;
    n++;
  }
  return n;
}

/** 자동 팔로우 (NOTI-02). 해제(muted)한 사람은 다시 넣지 않는다 */
export async function autoFollow(
  db: DbOrTx,
  workspaceId: string,
  pageId: string,
  userIds: string[],
  reason: 'created' | 'edited' | 'commented' | 'mentioned',
) {
  for (const u of new Set(userIds))
    await db.execute(sql`
      INSERT INTO page_followers (page_id, user_id, workspace_id, reason) VALUES (${pageId}, ${u}, ${workspaceId}, ${reason})
      ON CONFLICT (page_id, user_id) DO NOTHING`);
}

/** 문서 멘션은 같은 편집 세션(2시간)에서 같은 사람에게 한 번만 (LINK-01) */
export async function firstMentionInSession(
  redis: Redis,
  pageId: string,
  userId: string,
  actorId: string,
): Promise<boolean> {
  return (
    (await redis.set(
      `noti:mention:${pageId}:${userId}:${actorId}`,
      '1',
      'EX',
      MENTION_SESSION_SEC,
      'NX',
    )) === 'OK'
  );
}

/** M2 보안 M-1: 한 사람이 만들 수 있는 멘션 알림 수 (10분에 50개, 넘으면 조용히 버린다) */
export const MENTION_NOTIFY_LIMIT = PROVISIONAL.mentionNotifyLimit; // D-CMT01
const MENTION_NOTIFY_WINDOW_SEC = PROVISIONAL.mentionNotifyWindowSec; // D-CMT01

/** 멘션 알림 n개를 보내려 할 때 허용되는 개수 */
export async function takeMentionBudget(redis: Redis, actorId: string, n: number): Promise<number> {
  if (n <= 0) return 0;
  const key = `rl:mention-noti:${actorId}`;
  const [[, count]] = (await redis
    .multi()
    .incrby(key, n)
    .expire(key, MENTION_NOTIFY_WINDOW_SEC, 'NX')
    .exec()) as [[unknown, number], unknown];
  const before = count - n;
  return Math.max(0, Math.min(n, MENTION_NOTIFY_LIMIT - before));
}

/** 알림 요약: 200자, 줄바꿈 정리 */
export const snippetOf = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
