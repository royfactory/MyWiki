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
import { Inject, Injectable } from '@nestjs/common';
import { TIMINGS } from '@libro/shared';
import { jwtVerify, SignJWT } from 'jose';
import { CONFIG } from '../infra/tokens.js';
const ISSUER = 'sae-a-libro';
/** Access 토큰: HS256 JWT 15분 (AUTH-03). sub=userId, sid=sessionId */
let TokenService = class TokenService {
    key;
    constructor(config) {
        this.key = new TextEncoder().encode(config.LIBRO_JWT_SECRET);
    }
    async signAccess(user, now = new Date()) {
        const expiresAt = new Date(now.getTime() + TIMINGS.accessTokenTtlMs);
        const token = await new SignJWT({ sid: user.sessionId })
            .setProtectedHeader({ alg: 'HS256' })
            .setSubject(user.userId)
            .setIssuer(ISSUER)
            .setIssuedAt(Math.floor(now.getTime() / 1000))
            .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
            .sign(this.key);
        return { token, expiresAt };
    }
    async verifyAccess(token) {
        try {
            const { payload } = await jwtVerify(token, this.key, {
                issuer: ISSUER,
                algorithms: ['HS256'],
            });
            if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string')
                return null;
            return { userId: payload.sub, sessionId: payload.sid };
        }
        catch {
            return null;
        }
    }
};
TokenService = __decorate([
    Injectable(),
    __param(0, Inject(CONFIG)),
    __metadata("design:paramtypes", [Object])
], TokenService);
export { TokenService };
//# sourceMappingURL=token.service.js.map