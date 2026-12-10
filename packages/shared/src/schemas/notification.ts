import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { PageSummary } from './page.js';
import { UserRef } from './user.js';

// NOTI-01~03 알림 계약. 문구는 웹이 type + data로 만든다(i18n). 서버가 문장을 만드는 것은 이메일뿐

/** 05 §3.10 notifications.type */
export const NOTIFICATION_TYPES = [
  'mention',
  'comment_reply',
  'comment_on_followed',
  'shared',
  'access_request',
  'access_decided',
  'review_due',
  'review_expired',
  'job_done',
] as const;
export const NotificationType = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof NotificationType>;

/** 이메일로 보낼 수 있는 종류 (NOTI-03) */
export const EMAIL_NOTIFICATION_TYPES = [
  'mention',
  'comment_reply',
  'access_request',
  'review_due',
  'review_expired',
] as const;

/** 알림 부가 정보 (최대 200자 요약, 블록 이동용 blockId) */
export const NotificationData = z.object({
  /** 댓글·멘션 구절 요약 (200자). 권한을 잃은 페이지면 빠진다 */
  snippet: z.string().max(200).optional(),
  blockId: z.string().max(64).optional(),
  /** comment_on_followed: 'comment' | 'resolved' */
  event: z.enum(['comment', 'resolved']).optional(),
  /** access_request·access_decided: 요청 ID (알림에서 바로 승인·거절) */
  requestId: z.uuid().optional(),
  /** access_decided: approved | denied, shared·access_decided: 받은 역할 */
  decision: z.enum(['approved', 'denied']).optional(),
  role: z.enum(['view', 'comment', 'edit', 'full']).optional(),
  /** review_due·review_expired: 만료 시각 */
  expiresAt: z.string().optional(),
  /** job_done (IO-06·DB-08): 가져오기·내보내기·큰 CSV 가져오기 작업 ID · 종류 · 결과 */
  jobId: z.uuid().optional(),
  /** csv_import: DB-08 1만 행 초과 CSV(worker `db.import_csv`). page = 만든·행을 더한 DB (QA3) */
  jobKind: z.enum(['import', 'export', 'csv_import']).optional(),
  jobStatus: z.enum(['done', 'failed']).optional(),
});
export type NotificationData = z.infer<typeof NotificationData>;

export const NotificationDto = z.object({
  id: z.uuid(),
  type: NotificationType,
  /**
   * NOTI-01 보여 줄 때 권한을 다시 확인한다. false면 page·snippet이 빠진다("접근할 수 없는 페이지")
   */
  accessible: z.boolean(),
  /**
   * 페이지 상태 (POST /pages/resolve와 같은 규칙). trashed = 휴지통(휴지통에 가기 전 볼 수 있던 사람에게만),
   * inaccessible = 없음·영구 삭제·권한 없음. 페이지 없는 알림은 null
   */
  pageState: z.enum(['visible', 'trashed', 'inaccessible']).nullable(),
  pageId: z.uuid().nullable(),
  page: PageSummary.nullable(),
  threadId: z.uuid().nullable(),
  commentId: z.uuid().nullable(),
  /** 묶인 행위자 (최근 순, 최대 10명) */
  actors: z.array(UserRef),
  /** 묶인 행위자 전체 수 ("OOO님 외 N명") */
  actorCount: z.number().int().nonnegative(),
  data: NotificationData,
  readAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  /** 묶일 때마다 갱신 (정렬 기준) */
  updatedAt: IsoDateTime,
});
export type NotificationDto = z.infer<typeof NotificationDto>;

/** GET /notifications?cursor=&limit=&unread=true */
export const NotificationListQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unread: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export type NotificationListQuery = z.input<typeof NotificationListQuery>;

export const NotificationListResponse = z.object({
  items: z.array(NotificationDto),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});
export type NotificationListResponse = z.infer<typeof NotificationListResponse>;

/** POST /notifications/read — ids 또는 all */
export const ReadNotificationsBody = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(200) }),
  z.object({ all: z.literal(true) }),
]);
export type ReadNotificationsBody = z.infer<typeof ReadNotificationsBody>;

export const ReadNotificationsResponse = z.object({
  updated: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
  seq: z.number().int().nullable(),
});
export type ReadNotificationsResponse = z.infer<typeof ReadNotificationsResponse>;

/** GET /notifications/unread-count (사이드바 배지, 99+는 웹이 처리) */
export const UnreadCountResponse = z.object({ count: z.number().int().nonnegative() });
export type UnreadCountResponse = z.infer<typeof UnreadCountResponse>;

/**
 * GET/PUT /me/notification-settings (NOTI-03). email: off | mentions(멘션만) | all(멘션·답글·접근 요청·검토 기한).
 * 저장하지 않았으면 워크스페이스 emailDefault(true → all, false → off)
 */
export const NotificationSettings = z.object({ email: z.enum(['off', 'mentions', 'all']) });
export type NotificationSettings = z.infer<typeof NotificationSettings>;
