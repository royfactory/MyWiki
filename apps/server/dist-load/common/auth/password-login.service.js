var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@libro/shared';
import { CONNECTIONS, PASSWORD_AUTH } from '../infra/tokens.js';
import { DomainError } from '../errors/domain-error.js';
import { hit, rateLimit } from '../rate-limit/rate-limit.js';
/** 이메일별 실패 카운터 (05 §5 rl:login-email:{sha256}). 계정이 있든 없든 같은 키 규칙 */
export const loginEmailKey = (email) => `rl:login-email:${createHash('sha256').update(email).digest('hex')}`;
/**
 * AUTH-01 더미 계정 로그인.
 * - 시도마다 먼저 Redis 카운터로 자리를 잡고(원자적), 5회 초과 시도는 검증 없이 잠금 → 15분
 * - IP 단위 Rate limit 따로 (rl:login-ip:{ip})
 * - 실패 이유를 구분하지 않는다(INVALID_CREDENTIALS 하나), 없는 계정도 같은 시간이 걸린다(Provider가 더미 해시로 검증)
 */
let PasswordLoginService = class PasswordLoginService {
    provider;
    redis;
    constructor(provider, conn) {
        this.provider = provider;
        this.redis = conn.redis;
    }
    async verify(email, password, ip) {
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
};
PasswordLoginService = __decorate([
    Injectable(),
    __param(0, Inject(PASSWORD_AUTH)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, Object])
], PasswordLoginService);
export { PasswordLoginService };
//# sourceMappingURL=password-login.service.js.map