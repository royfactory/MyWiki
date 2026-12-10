import { z } from 'zod';

// 04 §10.2 이벤트 WebSocket 프레임. 연결: WSS {base}rt?ticket=<60초 1회용>&cursor=<seq>

/** 서버 → 클라이언트: 영속 이벤트 */
export const EventFrame = z.object({
  t: z.literal('ev'),
  seq: z.number().int().positive(),
  type: z.string(),
  ws: z.uuid(),
  at: z.iso.datetime({ offset: true }),
  data: z.unknown(),
});
export type EventFrame = z.infer<typeof EventFrame>;

/** 서버 → 클라이언트: 휘발성 (db.cell_focus 등, 저장하지 않음) */
export const EphemeralFrame = z.object({
  t: z.literal('eph'),
  type: z.string().min(1).max(64),
  data: z.unknown(),
});
export type EphemeralFrame = z.infer<typeof EphemeralFrame>;

export const ServerFrame = z.discriminatedUnion('t', [
  EventFrame,
  EphemeralFrame,
  /** 연결 직후. cursor = 서버 기준 재전송 시작점, heartbeatMs = ping 주기 */
  z.object({
    t: z.literal('hello'),
    connectionId: z.string(),
    ws: z.uuid(),
    heartbeatMs: z.number().int(),
  }),
  /** 재전송이 끝나고 실시간 수신 시작. seq = 지금까지 보낸 마지막 seq */
  z.object({ t: z.literal('ready'), seq: z.number().int().nonnegative() }),
  /** RT-03 간격이 1만 건 또는 48시간을 넘음 → 화면 데이터를 다시 불러오고 seq부터 다시 연결 */
  z.object({ t: z.literal('resync_required'), seq: z.number().int().nonnegative() }),
  /** RT-06 heartbeat. 클라이언트는 {t:'pong'}으로 답한다 */
  z.object({ t: z.literal('ping') }),
  z.object({ t: z.literal('error'), code: z.string(), message: z.string() }),
]);
export type ServerFrame = z.infer<typeof ServerFrame>;

export const ClientFrame = z.discriminatedUnion('t', [
  /** 열린 페이지(댓글·DB 이벤트 세부 수신용). 보낼 때마다 목록 전체를 바꾼다 (최대 50) */
  z.object({ t: z.literal('sub'), pages: z.array(z.uuid()).max(50) }),
  EphemeralFrame,
  z.object({ t: z.literal('ack'), seq: z.number().int().nonnegative() }),
  z.object({ t: z.literal('pong') }),
  z.object({ t: z.literal('ping') }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;

/** 이벤트 WS 종료 코드 */
export const RT_CLOSE = {
  /** 세션 폐기·만료 (AUTH-03) → 클라이언트 로그아웃 */
  sessionRevoked: 4001,
  /** heartbeat 2회 놓침 */
  heartbeatTimeout: 4002,
  /** 사용자당 연결 상한 초과 */
  tooManyConnections: 4008,
  /** 서버 재시작 (곧바로 재연결) */
  serviceRestart: 1012,
} as const;

/** 휘발성 이벤트 허용 목록 (클라이언트 → 서버 eph) */
export const EPHEMERAL_TYPES = ['db.cell_focus'] as const;
