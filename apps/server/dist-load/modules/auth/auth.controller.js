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
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res, } from '@nestjs/common';
import { LoginBody, REFRESH_COOKIE, SessionListResponse, SessionResponse, } from '@libro/shared';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import { PasswordLoginService } from '../../common/auth/password-login.service.js';
import { clearRefreshCookie, refreshCookiePath, setRefreshCookie, } from '../../common/auth/refresh-cookie.js';
import { SessionService } from '../../common/auth/session.service.js';
import { TokenService } from '../../common/auth/token.service.js';
import { DomainError, notFound } from '../../common/errors/domain-error.js';
import { CONFIG, DB } from '../../common/infra/tokens.js';
import { assertSameOrigin } from '../../common/security/csrf.js';
import { limitWrite } from '../../common/rate-limit/rate-limit.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { loadMe, primaryWorkspaceOf } from '../me/me.repo.js';
import { UserRefs } from '../users/user-refs.js';
/**
 * AUTH-01 · AUTH-03 (04 §8.1). Refresh 토큰은 HttpOnly 쿠키 `libro_rt`
 * (Path = {base}api/v1/auth, SameSite=Lax, 30일), Access 토큰은 응답 본문(메모리 보관, 15분).
 */
let AuthController = class AuthController {
    config;
    db;
    conn;
    passwords;
    sessions;
    tokens;
    users;
    constructor(config, db, conn, passwords, sessions, tokens, users) {
        this.config = config;
        this.db = db;
        this.conn = conn;
        this.passwords = passwords;
        this.sessions = sessions;
        this.tokens = tokens;
        this.users = users;
    }
    /** AUTH-01 더미 계정 로그인 (LIBRO_DEV_LOGIN=true일 때만, 아니면 404) */
    async login(body, req, reply) {
        if (!this.config.LIBRO_DEV_LOGIN)
            throw notFound();
        this.csrf(req);
        const userId = await this.passwords.verify(body.email, body.password, req.ip);
        const me = await this.me(userId);
        const { sessionId, refreshToken } = await this.sessions.create(userId, {
            device: req.headers['user-agent'],
            ip: req.ip,
        });
        this.setRefreshCookie(req, reply, refreshToken);
        const access = await this.tokens.signAccess({ userId, sessionId });
        return respond(SessionResponse, {
            accessToken: access.token,
            accessTokenExpiresAt: access.expiresAt.toISOString(),
            user: me,
        });
    }
    /** AUTH-03 토큰 갱신 (rotation, 재사용 감지 시 계열 폐기) */
    async refresh(req, reply) {
        this.csrf(req);
        const presented = req.cookies[REFRESH_COOKIE];
        const rotated = presented ? await this.sessions.rotate(presented, { ip: req.ip }) : null;
        if (!rotated) {
            this.clearRefreshCookie(req, reply);
            throw new DomainError('UNAUTHENTICATED');
        }
        let me;
        try {
            me = await this.me(rotated.userId);
        }
        catch (err) {
            await this.sessions.revoke(rotated.sessionId, rotated.userId, 'deactivated');
            this.clearRefreshCookie(req, reply);
            throw err;
        }
        if (rotated.refreshToken)
            this.setRefreshCookie(req, reply, rotated.refreshToken);
        const access = await this.tokens.signAccess({
            userId: rotated.userId,
            sessionId: rotated.sessionId,
        });
        return respond(SessionResponse, {
            accessToken: access.token,
            accessTokenExpiresAt: access.expiresAt.toISOString(),
            user: me,
        });
    }
    /** AUTH-03 로그아웃: 현재 기기만 */
    async logout(me, req, reply) {
        await this.sessions.revoke(me.sessionId, me.userId, 'logout');
        this.clearRefreshCookie(req, reply);
    }
    /** AUTH-03 로그인된 기기 목록 */
    async listSessions(me) {
        const rows = await this.sessions.list(me.userId);
        return respond(SessionListResponse, {
            items: rows.map((s) => ({
                id: s.id,
                device: s.device,
                ip: s.ip,
                lastSeenAt: s.lastSeenAt.toISOString(),
                createdAt: s.createdAt.toISOString(),
                current: s.id === me.sessionId,
            })),
        });
    }
    /** AUTH-03 개별 기기 로그아웃 (남의 세션 ID는 404) */
    async revokeSession(me, id) {
        await limitWrite(this.conn.redis, 'session-revoke', me.userId);
        const ok = await this.sessions.revoke(id, me.userId, 'logout');
        if (!ok)
            throw notFound();
    }
    /** AUTH-03 다른 모든 기기에서 로그아웃 (현재 기기는 남긴다) */
    async revokeOthers(me) {
        await limitWrite(this.conn.redis, 'session-revoke', me.userId);
        return { revoked: await this.sessions.revokeOthers(me.userId, me.sessionId) };
    }
    async me(userId) {
        const ws = await primaryWorkspaceOf(this.db, userId);
        const me = ws ? await loadMe(this.db, ws, userId, (u) => this.users.avatarUrl(u)) : null;
        if (!me)
            throw new DomainError('INVALID_CREDENTIALS');
        return me;
    }
    csrf(req) {
        assertSameOrigin(req.headers, this.config.allowedOrigins, this.config.NODE_ENV === 'production');
    }
    cookiePath(req) {
        return refreshCookiePath(this.config, req);
    }
    setRefreshCookie(req, reply, token) {
        setRefreshCookie(this.config, req, reply, token);
    }
    clearRefreshCookie(req, reply) {
        clearRefreshCookie(this.config, req, reply);
    }
};
__decorate([
    Public(),
    Post('auth/login'),
    HttpCode(200),
    __param(0, Body(new ZodPipe(LoginBody))),
    __param(1, Req()),
    __param(2, Res({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [void 0, Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "login", null);
__decorate([
    Public(),
    Post('auth/refresh'),
    HttpCode(200),
    __param(0, Req()),
    __param(1, Res({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "refresh", null);
__decorate([
    Perm('self'),
    Post('auth/logout'),
    HttpCode(204),
    __param(0, CurrentActor()),
    __param(1, Req()),
    __param(2, Res({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object, Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "logout", null);
__decorate([
    Perm('self'),
    Get('me/sessions'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "listSessions", null);
__decorate([
    Perm('self'),
    Delete('me/sessions/:id'),
    HttpCode(204),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "revokeSession", null);
__decorate([
    Perm('self'),
    Delete('me/sessions'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AuthController.prototype, "revokeOthers", null);
AuthController = __decorate([
    Controller(),
    __param(0, Inject(CONFIG)),
    __param(1, Inject(DB)),
    __param(2, Inject(CONNECTIONS)),
    __param(3, Inject(PasswordLoginService)),
    __param(4, Inject(SessionService)),
    __param(5, Inject(TokenService)),
    __param(6, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, Object, Object, PasswordLoginService,
        SessionService,
        TokenService,
        UserRefs])
], AuthController);
export { AuthController };
//# sourceMappingURL=auth.controller.js.map