import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

/**
 * ADM-05 사용자당 공동 편집 연결 수 상한 (인스턴스 합계, 05 §5 `collab:conns:{userId}`).
 * ZSET 멤버 = `{인스턴스}:{socketId}:{문서}`, 점수 = 만료 시각(ms). 인스턴스가 살아 있는 연결의 만료를 주기적으로 늘리고,
 * 끊기면 지운다. 인스턴스가 죽으면 그 멤버는 TTL 뒤 저절로 빠진다.
 */
export const collabConnKey = (userId: string) => `collab:conns:${userId}`;
export const COLLAB_CONN_TTL_MS = 90_000;
export const COLLAB_CONN_REFRESH_MS = 30_000;

// KEYS[1]=키, ARGV: now, limit, member, exp, ttl → 1 허용 / 0 초과
const ACQUIRE = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
if redis.call('ZSCORE', key, ARGV[3]) then
  redis.call('ZADD', key, tonumber(ARGV[4]), ARGV[3])
  return 1
end
if redis.call('ZCARD', key) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', key, tonumber(ARGV[4]), ARGV[3])
redis.call('PEXPIRE', key, tonumber(ARGV[5]))
return 1`;

export class CollabConnectionLimiter {
  readonly instanceId = randomUUID();
  constructor(
    private readonly redis: Redis,
    private readonly limit: number,
    private readonly ttlMs = COLLAB_CONN_TTL_MS,
  ) {}

  member(socketId: string, documentName: string) {
    return `${this.instanceId}:${socketId}:${documentName}`;
  }

  /** 허용이면 true. Redis 오류면 null (호출자가 인스턴스 기준으로 판단) */
  async acquire(userId: string, socketId: string, documentName: string): Promise<boolean | null> {
    const now = Date.now();
    try {
      const r = await this.redis.eval(
        ACQUIRE,
        1,
        collabConnKey(userId),
        now,
        this.limit,
        this.member(socketId, documentName),
        now + this.ttlMs,
        this.ttlMs,
      );
      return Number(r) === 1;
    } catch {
      return null;
    }
  }

  async release(userId: string, socketId: string, documentName: string): Promise<void> {
    await this.redis
      .zrem(collabConnKey(userId), this.member(socketId, documentName))
      .catch(() => {});
  }

  /** 이 인스턴스의 살아 있는 연결 만료를 늘린다 (XX: 이미 지워진 멤버는 다시 만들지 않는다) */
  async refresh(live: Array<{ userId: string; socketId: string; documentName: string }>) {
    if (!live.length) return;
    const exp = Date.now() + this.ttlMs;
    const multi = this.redis.multi();
    for (const c of live) {
      multi.zadd(collabConnKey(c.userId), 'XX', exp, this.member(c.socketId, c.documentName));
      multi.pexpire(collabConnKey(c.userId), this.ttlMs);
    }
    await multi.exec().catch(() => {});
  }
}
