import { randomBytes } from 'node:crypto';
import { TIMINGS } from '@libro/shared';
import type { Redis } from 'ioredis';

// 04 §8.1 · 05 §5 이벤트·공동 편집 연결용 60초 1회용 티켓 (GETDEL)

export type TicketKind = 'rt' | 'collab';
export interface TicketPayload {
  userId: string;
  sessionId: string;
  workspaceId: string;
  /** collab 티켓만: 이 페이지 문서에만 쓸 수 있다 */
  pageId?: string;
}

const key = (kind: TicketKind, id: string) => `ticket:${kind}:${id}`;

export async function issueTicket(redis: Redis, kind: TicketKind, payload: TicketPayload) {
  const ticket = randomBytes(24).toString('base64url');
  const ttlSec = Math.ceil(TIMINGS.ticketTtlMs / 1000);
  await redis.set(key(kind, ticket), JSON.stringify(payload), 'EX', ttlSec);
  return { ticket, expiresAt: new Date(Date.now() + ttlSec * 1000) };
}

/** 한 번만 쓸 수 있다 (GETDEL). 형식이 이상하면 Redis를 보지 않는다 */
export async function consumeTicket(
  redis: Redis,
  kind: TicketKind,
  ticket: string | null | undefined,
) {
  if (!ticket || !/^[A-Za-z0-9_-]{20,64}$/.test(ticket)) return null;
  const raw = await redis.getdel(key(kind, ticket));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as TicketPayload;
  } catch {
    return null;
  }
}
