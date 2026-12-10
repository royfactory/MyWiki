import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { DomainError } from './errors/domain-error.js';

const TTL_SEC = 24 * 3600;

/**
 * 04 §9.1 `Idempotency-Key`: 같은 사용자·같은 키의 재시도는 처음 결과를 그대로 돌려준다.
 * 본문이 다르면 409 IDEMPOTENCY_CONFLICT, 처리 중이면 409 CONFLICT
 */
export async function idempotent<T>(
  redis: Redis,
  userId: string,
  scope: string,
  key: string | undefined,
  body: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key))
    throw new DomainError('VALIDATION_FAILED', 'Idempotency-Key 형식이 아닙니다');
  const rkey = `idem:${userId}:${scope}:${key}`;
  const hash = createHash('sha256')
    .update(JSON.stringify(body ?? null))
    .digest('hex');
  const claimed = await redis.set(rkey, JSON.stringify({ hash, state: 'pending' }), 'EX', 60, 'NX');
  if (claimed !== 'OK') {
    const prev = JSON.parse((await redis.get(rkey)) ?? '{}') as {
      hash?: string;
      state?: string;
      result?: T;
    };
    if (prev.hash !== hash) throw new DomainError('IDEMPOTENCY_CONFLICT');
    if (prev.state !== 'done') throw new DomainError('CONFLICT', '같은 요청을 처리하는 중입니다');
    return prev.result as T;
  }
  try {
    const result = await fn();
    await redis.set(rkey, JSON.stringify({ hash, state: 'done', result }), 'EX', TTL_SEC);
    return result;
  } catch (err) {
    await redis.del(rkey);
    throw err;
  }
}
