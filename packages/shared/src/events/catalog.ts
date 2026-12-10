import { z } from 'zod';
import type { AudienceKind } from './audience.js';
import {
  PageCover,
  PageFont,
  PageIcon,
  PagePlacement,
  TreeItemEvent,
  VerificationDto,
} from '../schemas/page.js';
import { TeamspaceSummary } from '../schemas/teamspace.js';
import { CommentDto, ThreadDto } from '../schemas/comment.js';
import { NotificationDto } from '../schemas/notification.js';
import { CellValue, DbPropertyDto, DbViewDto, RowDto } from '../schemas/database.js';

// 04 §10.3 이벤트 카탈로그. 이름 규칙 `<리소스>.<과거분사>` (07 §3).
// 새 이벤트는 여기(type + data Zod + audience)에 등록한다 — 등록하지 않은 type은 Publisher가 거부한다.
// data에 볼 수 없는 페이지의 제목·본문을 넣지 않는다 (RT-04).

const id = z.uuid();
const ids = z.array(z.uuid()).min(1);

export const EVENT_CATALOG = {
  /** PAGE-01 부모(또는 팀스페이스 루트·개인 공간)를 볼 수 있는 사람 → 트리에 끼워 넣는다 */
  'page.created': { audience: 'pages', data: z.object({ page: TreeItemEvent }) },
  /** PAGE-02·05 제목은 collab 저장 시, 나머지는 PATCH /pages/:id */
  'page.updated': {
    audience: 'pages',
    data: z.object({
      pageId: id,
      changes: z
        .object({
          title: z.string(),
          icon: PageIcon.nullable(),
          cover: PageCover.nullable(),
          locked: z.boolean(),
          fullWidth: z.boolean(),
          smallText: z.boolean(),
          font: PageFont,
        })
        .partial(),
    }),
  },
  /**
   * PAGE-04 옮겨진 페이지를 (이동 후) 볼 수 있는 사람만. page = 새 위치의 트리 항목(hasChildren 없음).
   * 하위는 함께 옮겨진다(descendantCount). 이전 위치에서만 보이던 사람은 page.removed_from_tree
   */
  'page.moved': {
    audience: 'pages',
    data: z.object({
      pageId: id,
      from: PagePlacement,
      to: PagePlacement,
      sortKey: z.string(),
      page: TreeItemEvent,
      descendantCount: z.number().int().nonnegative(),
    }),
  },
  /**
   * VER-04 휴지통으로 보낸 루트만 싣는다 (하위 ID는 싣지 않는다 — 받는 사람이 못 보는 하위가 있을 수 있다).
   * 트리에서 루트를 지우면 그 아래도 사라진다
   */
  'page.trashed': {
    audience: 'pages',
    data: z.object({ rootId: id, parentId: id.nullable(), teamspaceId: id.nullable() }),
  },
  /**
   * PAGE-04 이동 후 이 페이지를 볼 수 없게 된 사람(이전 위치에서는 보였다)에게: 트리에서 빼라는 신호.
   * 제목·아이콘·새 위치는 싣지 않는다. 서버 전용 필드(`_`로 시작)는 Gateway가 보내기 전에 지운다
   */
  'page.removed_from_tree': {
    audience: 'pages',
    data: z.object({
      pageId: id,
      fromParentId: id.nullable(),
      teamspaceId: id.nullable(),
      _from: z
        .object({
          inheritPath: z.array(id),
          atRoot: z.boolean(),
          teamspaceId: id.nullable(),
          ownerUserId: id.nullable(),
        })
        .optional(),
    }),
  },
  'page.restored': { audience: 'pages', data: z.object({ pageIds: ids, page: TreeItemEvent }) },
  /** VER-04 영구 삭제. 페이지가 없으므로 지우기 전 full 보유자(_userIds, 서버 전용)에게만 보낸다 */
  'page.purged': {
    audience: 'pages',
    data: z.object({ pageIds: ids, _userIds: z.array(id).optional() }),
  },
  'page.access_changed': { audience: 'pages', data: z.object({ pageIds: ids }) },
  'page.content_saved': {
    audience: 'subscribers',
    data: z.object({ pageId: id, docVersion: z.number().int(), updatedBy: id.nullable() }),
  },
  /** CMT-03 새 스레드·답글 (페이지 구독자, 볼 수 있는 사람). thread는 새 스레드일 때만 */
  'comment.created': {
    audience: 'subscribers',
    data: z.object({ pageId: id, threadId: id, comment: CommentDto, thread: ThreadDto.optional() }),
  },
  'comment.updated': {
    audience: 'subscribers',
    data: z.object({ pageId: id, threadId: id, comment: CommentDto }),
  },
  'comment.deleted': {
    audience: 'subscribers',
    data: z.object({ pageId: id, threadId: id, comment: CommentDto }),
  },
  'thread.resolved': { audience: 'subscribers', data: z.object({ pageId: id, thread: ThreadDto }) },
  'thread.reopened': { audience: 'subscribers', data: z.object({ pageId: id, thread: ThreadDto }) },
  /** NOTI-01 받는 사람 본인. 묶이면 같은 id로 다시 온다(updatedAt 갱신) */
  'notification.created': { audience: 'users', data: z.object({ notification: NotificationDto }) },
  /** ids 또는 all=true (모두 읽음) */
  'notification.read': {
    audience: 'users',
    data: z.object({
      ids: z.array(id),
      all: z.boolean().optional(),
      unreadCount: z.number().int().nonnegative().optional(),
    }),
  },
  /** WS-02 공개면 모든 멤버, 비공개면 팀스페이스 멤버 */
  'teamspace.created': {
    audience: 'teamspace',
    data: z.object({ teamspaceId: id, teamspace: TeamspaceSummary }),
  },
  /** WS-02 설정 변경·보관·해제·삭제(deleted: true) */
  'teamspace.updated': {
    audience: 'teamspace',
    data: z.object({
      teamspaceId: id,
      teamspace: TeamspaceSummary,
      deleted: z.boolean().optional(),
    }),
  },
  /** WS-03 멤버 변경. userIds = 영향을 받은 사용자(빠진 사람 포함 → 그 사람에게도 간다) */
  'teamspace.member_changed': {
    audience: 'teamspace',
    data: z.object({ teamspaceId: id, teamspace: TeamspaceSummary, userIds: z.array(id) }),
  },
  /** M4 DB 구독자(DB 페이지를 sub한 연결). 속성·보기가 바뀌면 바뀐 것만 (deleted = 지운 ID) */
  'db.schema_changed': {
    audience: 'subscribers',
    data: z.object({
      dbId: id,
      properties: z.array(DbPropertyDto).optional(),
      views: z.array(DbViewDto).optional(),
      deletedPropertyIds: z.array(id).optional(),
      deletedViewIds: z.array(id).optional(),
      viewOrder: z.array(id).optional(),
      /** 행 값이 크게 바뀜(타입 변환·CSV) → 다시 조회 */
      reload: z.boolean().optional(),
    }),
  },
  'db.row_created': {
    audience: 'subscribers',
    data: z.object({ dbId: id, rows: z.array(RowDto) }),
  },
  /** 셀 변경 (LWW, 서버 시각). changes: propertyId → 값(null = 비움), 제목은 title 속성 ID로 */
  'db.row_updated': {
    audience: 'subscribers',
    data: z.object({
      dbId: id,
      rowIds: ids,
      changes: z.record(z.string(), CellValue),
      updatedAt: z.string(),
      updatedBy: id.nullable(),
      /** 보드 이동: 보기별 순서 */
      order: z
        .object({ viewId: id, rowId: id, groupKey: z.string().nullable(), sortKey: z.string() })
        .optional(),
    }),
  },
  'db.rows_deleted': { audience: 'subscribers', data: z.object({ dbId: id, rowIds: ids }) },
  'job.progress': { audience: 'users', data: z.looseObject({ jobId: id, kind: z.string() }) },
  'job.completed': { audience: 'users', data: z.looseObject({ jobId: id, kind: z.string() }) },
  /** VRF-01 검증 표시·해제·만료·검증 후 수정됨 (verification=null이면 해제) */
  'verification.changed': {
    audience: 'pages',
    data: z.object({ pageId: id, verification: VerificationDto.nullable() }),
  },
  'session.revoked': { audience: 'users', data: z.object({ sessionId: id.optional() }) },
} as const satisfies Record<string, { audience: AudienceKind; data: z.ZodType }>;

export type EventType = keyof typeof EVENT_CATALOG;
export const EVENT_TYPES = Object.keys(EVENT_CATALOG) as EventType[];
export type EventData<T extends EventType> = z.infer<(typeof EVENT_CATALOG)[T]['data']>;
export const isEventType = (t: string): t is EventType => t in EVENT_CATALOG;
