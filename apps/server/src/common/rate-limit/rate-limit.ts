import { SetMetadata } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { DomainError } from '../errors/domain-error.js';
import { PROVISIONAL } from '@libro/shared';

/** 고정 구간 카운터. 구간 시작(SET NX EX)과 증가(INCR)를 MULTI 하나로 보낸다 */
export async function hit(
  redis: Redis,
  key: string,
  windowSec: number,
): Promise<{ count: number; ttl: number }> {
  const res = (await redis
    .multi()
    .set(key, 0, 'EX', windowSec, 'NX')
    .incr(key)
    .ttl(key)
    .exec()) as Array<[Error | null, unknown]>;
  const err = res.find(([e]) => e)?.[0];
  if (err) throw err;
  return { count: Number(res[1]![1]), ttl: Number(res[2]![1]) };
}

/**
 * 사용자별 쓰기·남용 한도 (ADM-05). [한도, 구간(초)]. 값은 PROVISIONAL.rateLimits (08 D-SEC01·D-ADM02·D-CMT01·D-PERM05)
 */
export const WRITE_LIMITS = PROVISIONAL.rateLimits;

export type WriteLimitScope = keyof typeof WRITE_LIMITS;
export const WRITE_LIMIT_META = 'libro:write-limit';
/** 경로별 사용자 쓰기 한도 (ADM-05). 가드가 인증·권한 확인 뒤 센다 */
export const WriteLimit = (scope: WriteLimitScope) => SetMetadata(WRITE_LIMIT_META, scope);

export async function rateLimit(
  redis: Redis,
  scope: string,
  key: string,
  limit: number,
  windowSec: number,
) {
  const { count, ttl } = await hit(redis, `rl:${scope}:${key}`, windowSec);
  if (count > limit)
    throw new DomainError('RATE_LIMITED', undefined, undefined, {
      'retry-after': String(ttl > 0 ? ttl : windowSec),
    });
}

export function limitWrite(redis: Redis, scope: keyof typeof WRITE_LIMITS, userId: string) {
  const [limit, windowSec] = WRITE_LIMITS[scope];
  return rateLimit(redis, scope, userId, limit, windowSec);
}
