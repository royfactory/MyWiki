import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  LoginBody,
  REFRESH_COOKIE,
  RevokeSessionsResponse,
  SessionListResponse,
  SessionResponse,
  type MeDto,
} from '@libro/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { PasswordLoginService } from '../../common/auth/password-login.service.js';
import {
  clearRefreshCookie,
  refreshCookiePath,
  setRefreshCookie,
} from '../../common/auth/refresh-cookie.js';
import { SessionService } from '../../common/auth/session.service.js';
import { TokenService } from '../../common/auth/token.service.js';
import { DomainError, notFound } from '../../common/errors/domain-error.js';
import { CONFIG, DB } from '../../common/infra/tokens.js';
import { assertSameOrigin } from '../../common/security/csrf.js';
import { limitWrite } from '../../common/rate-limit/rate-limit.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import type { Connections } from '../../common/infra/connections.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import type { Config } from '../../config.js';
import { loadMe, primaryWorkspaceOf } from '../me/me.repo.js';
import { UserRefs } from '../users/user-refs.js';

/**
 * AUTH-01 · AUTH-03 (04 §8.1). Refresh 토큰은 HttpOnly 쿠키 `libro_rt`
 * (Path = {base}api/v1/auth, SameSite=Lax, 30일), Access 토큰은 응답 본문(메모리 보관, 15분).
 */
@Controller()
export class AuthController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(PasswordLoginService) private readonly passwords: PasswordLoginService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  /** AUTH-01 더미 계정 로그인 (LIBRO_DEV_LOGIN=true일 때만, 아니면 404) */
  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(LoginBody)) body: ReturnType<typeof LoginBody.parse>,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SessionResponse> {
    if (!this.config.LIBRO_DEV_LOGIN) throw notFound();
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
  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SessionResponse> {
    this.csrf(req);
    const presented = req.cookies[REFRESH_COOKIE];
    const rotated = presented ? await this.sessions.rotate(presented, { ip: req.ip }) : null;
    if (!rotated) {
      this.clearRefreshCookie(req, reply);
      throw new DomainError('UNAUTHENTICATED');
    }
    let me: MeDto;
    try {
      me = await this.me(rotated.userId);
    } catch (err) {
      await this.sessions.revoke(rotated.sessionId, rotated.userId, 'deactivated');
      this.clearRefreshCookie(req, reply);
      throw err;
    }
    if (rotated.refreshToken) this.setRefreshCookie(req, reply, rotated.refreshToken);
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
  @Perm('self')
  @Post('auth/logout')
  @HttpCode(204)
  async logout(
    @CurrentActor() me: Actor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.sessions.revoke(me.sessionId, me.userId, 'logout');
    this.clearRefreshCookie(req, reply);
  }

  /** AUTH-03 로그인된 기기 목록 */
  @Perm('self')
  @Get('me/sessions')
  async listSessions(@CurrentActor() me: Actor): Promise<SessionListResponse> {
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
  @Perm('self')
  @Delete('me/sessions/:id')
  @HttpCode(204)
  async revokeSession(
    @CurrentActor() me: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await limitWrite(this.conn.redis, 'session-revoke', me.userId);
    const ok = await this.sessions.revoke(id, me.userId, 'logout');
    if (!ok) throw notFound();
  }

  /** AUTH-03 다른 모든 기기에서 로그아웃 (현재 기기는 남긴다) */
  @Perm('self')
  @Delete('me/sessions')
  async revokeOthers(@CurrentActor() me: Actor): Promise<RevokeSessionsResponse> {
    await limitWrite(this.conn.redis, 'session-revoke', me.userId);
    return { revoked: await this.sessions.revokeOthers(me.userId, me.sessionId) };
  }

  private async me(userId: string): Promise<MeDto> {
    const ws = await primaryWorkspaceOf(this.db, userId);
    const me = ws ? await loadMe(this.db, ws, userId, (u) => this.users.avatarUrl(u)) : null;
    if (!me) throw new DomainError('INVALID_CREDENTIALS');
    return me;
  }

  private csrf(req: FastifyRequest) {
    assertSameOrigin(
      req.headers,
      this.config.allowedOrigins,
      this.config.NODE_ENV === 'production',
    );
  }

  cookiePath(req: FastifyRequest): string {
    return refreshCookiePath(this.config, req);
  }

  private setRefreshCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
    setRefreshCookie(this.config, req, reply, token);
  }

  private clearRefreshCookie(req: FastifyRequest, reply: FastifyReply) {
    clearRefreshCookie(this.config, req, reply);
  }
}
