import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PasswordAuthProvider } from '@libro/providers';
import { LIMITS } from '@libro/shared';
import type { Redis } from 'ioredis';
import { CONNECTIONS, PASSWORD_AUTH } from '../infra/tokens.js';
import type { Connections } from '../infra/connections.js';
import { DomainError } from '../errors/domain-error.js';
import { hit, rateLimit } from '../rate-limit/rate-limit.js';

/** 이메일별 실패 카운터 (05 §5 rl:login-email:{sha256}). 계정이 있든 없든 같은 키 규칙 */
export const loginEmailKey = (email: string) =>
  `rl:login-email:${createHash('sha256').update(email).digest('hex')}`;

/**
 * AUTH-01 더미 계정 로그인.
 * - 시도마다 먼저 Redis 카운터로 자리를 잡고(원자적), 5회 초과 시도는 검증 없이 잠금 → 15분
 * - IP 단위 Rate limit 따로 (rl:login-ip:{ip})
 * - 실패 이유를 구분하지 않는다(INVALID_CREDENTIALS 하나), 없는 계정도 같은 시간이 걸린다(Provider가 더미 해시로 검증)
 */
@Injectable()
export class PasswordLoginService {
  private readonly redis: Redis;
  constructor(
    @Inject(PASSWORD_AUTH) private readonly provider: PasswordAuthProvider,
    @Inject(CONNECTIONS) conn: Connections,
  ) {
    this.redis = conn.redis;
  }

  async verify(email: string, password: string, ip: string): Promise<string> {
    await rateLimit(this.redis, 'login-ip', ip, LIMITS.loginPerIpPerMinute, 60);
    const key = loginEmailKey(email);
    const attempt = await hit(this.redis, key, LIMITS.loginLockSec);
    if (attempt.count > LIMITS.loginMaxFailures) {
      throw new DomainError('ACCOUNT_LOCKED', undefined, undefined, {
        'retry-after': String(attempt.ttl > 0 ? attempt.ttl : LIMITS.loginLockSec),
      });
    }
    const ok = await this.provider.verifyPassword(email, password);
    if (!ok) {
      // 5번째 실패부터 15분을 다시 잰다
      if (attempt.count >= LIMITS.loginMaxFailures)
        await this.redis.expire(key, LIMITS.loginLockSec);
      throw new DomainError('INVALID_CREDENTIALS');
    }
    await this.redis.del(key);
    return ok.userId;
  }
}
