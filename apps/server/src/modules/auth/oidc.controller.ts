import { createHash, randomBytes } from 'node:crypto';
import { Controller, Get, Inject, Query, Req, Res } from '@nestjs/common';
import type { Database } from '@libro/db';
import type { OidcAuthProvider } from '@libro/providers';
import { AuthConfigResponse, OidcStartQuery, type OidcErrorCode } from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../../common/auth/decorators.js';
import { linkOidcUser } from '../../common/auth/oidc-link.js';
import {
  refreshCookiePath,
  requestBasePath,
  setRefreshCookie,
} from '../../common/auth/refresh-cookie.js';
import { SessionService } from '../../common/auth/session.service.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import type { Logger } from '../../common/infra/logger.js';
import { createOidc } from '../../common/infra/providers.js';
import { CONFIG, CONNECTIONS, DB, LOGGER, SIGNER } from '../../common/infra/tokens.js';
import type { UrlSigner } from '../../common/security/url-signer.js';
import { workspaceLogoUrl } from '../admin/logo.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import type { Config } from '../../config.js';
import { primaryWorkspaceOf } from '../me/me.repo.js';

/** state·nonce·PKCE 보관 (Redis 5분, 1회용) */
export const OIDC_STATE_TTL_SEC = 300;
export const oidcStateKey = (state: string) => `oidc:state:${state}`;
/** state를 시작한 브라우저에 묶는 쿠키 (로그인 CSRF 방지) */
export const OIDC_STATE_COOKIE = 'libro_oidc';

interface StoredState {
  nonce: string;
  verifier: string;
  redirectUri: string;
  returnTo: string;
}

const b64url = (b: Buffer) => b.toString('base64url');

/** 앱 안 경로만 (open redirect 방지): `/`로 시작, `//`·`/\`·제어 문자·스킴 없음. 아니면 `/` */
export function safeReturnTo(v: string | undefined): string {
  if (!v || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return '/';
  // 제어 문자(0x00~0x1f, 0x7f)·역슬래시
  if ([...v].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f || ch === '\\'))
    return '/';
  if (v === '/login' || v.startsWith('/login?')) return '/';
  try {
    const u = new URL(v, 'http://libro.invalid');
    if (u.origin !== 'http://libro.invalid') return '/';
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return '/';
  }
}

const CallbackQuery = z.object({
  code: z.string().max(4096).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
});

/**
 * AUTH-02 OIDC 로그인 (Entra ID / 개발 mock-oauth2-server). 04 §8.1
 * start: state·nonce·PKCE(S256) → Redis 5분 + state 쿠키 → IdP로 302
 * callback: state 1회 소비·쿠키 대조 → 코드 교환·id_token 검증(issuer·aud·nonce, Entra면 tid) →
 * linkOidcUser(entra_oid 기준) → 세션 발급(Refresh 쿠키) → `{base}{returnTo}`로 302. 실패는 `{base}login?sso_error=`
 */
@Controller('auth')
export class OidcController {
  private readonly provider: OidcAuthProvider | null;
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(SIGNER) private readonly signer: UrlSigner,
  ) {
    this.provider = createOidc(config);
  }

  /** 로그인 화면 버튼 표시용 */
  @Public()
  @Get('config')
  async authConfig(@Req() req: FastifyRequest): Promise<AuthConfigResponse> {
    const base = requestBasePath(this.config, req);
    const { rows } = await this.db.execute<{ id: string; name: string; logo_key: string | null }>(
      sql`SELECT id, name, logo_key FROM workspaces ORDER BY created_at, id LIMIT 1`,
    );
    const w = rows[0];
    return respond(AuthConfigResponse, {
      workspace: w
        ? { name: w.name, logoUrl: workspaceLogoUrl(this.signer, w.id, w.logo_key) }
        : null,
      devLogin: this.config.LIBRO_DEV_LOGIN,
      oidc: {
        enabled: !!this.provider,
        provider: this.provider?.providerName ?? null,
        startUrl: this.provider ? `${base}api/v1/auth/oidc/start` : null,
      },
    });
  }

  @Public()
  @Get('oidc/start')
  async start(
    @Query(new ZodPipe(OidcStartQuery)) q: z.output<typeof OidcStartQuery>,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!this.provider) throw new DomainError('NOT_FOUND');
    await rateLimit(this.conn.redis, 'oidc-start', req.ip, 30, 60);
    const state = b64url(randomBytes(32));
    const nonce = b64url(randomBytes(32));
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const redirectUri = this.callbackUrl(req);
    const stored: StoredState = {
      nonce,
      verifier,
      redirectUri,
      returnTo: safeReturnTo(q.returnTo),
    };
    let url: string;
    try {
      url = await this.provider.authorizationUrl({
        state,
        nonce,
        redirectUri,
        codeChallenge: challenge,
      });
    } catch (err) {
      this.logger.warn({ err }, 'oidc: discovery 실패');
      return this.fail(req, reply, 'failed');
    }
    await this.conn.redis.set(
      oidcStateKey(state),
      JSON.stringify(stored),
      'EX',
      OIDC_STATE_TTL_SEC,
    );
    reply.setCookie(OIDC_STATE_COOKIE, state, {
      httpOnly: true,
      secure: this.config.LIBRO_COOKIE_SECURE,
      sameSite: 'lax',
      path: refreshCookiePath(this.config, req),
      maxAge: OIDC_STATE_TTL_SEC,
    });
    reply.header('cache-control', 'no-store').redirect(url, 302);
  }

  @Public()
  @Get('oidc/callback')
  async callback(
    @Query(new ZodPipe(CallbackQuery)) q: z.output<typeof CallbackQuery>,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!this.provider) return this.fail(req, reply, 'disabled');
    await rateLimit(this.conn.redis, 'oidc-callback', req.ip, 30, 60);
    const cookieState = req.cookies[OIDC_STATE_COOKIE];
    reply.clearCookie(OIDC_STATE_COOKIE, { path: refreshCookiePath(this.config, req) });
    if (!q.state) return this.fail(req, reply, 'failed');
    const raw = await this.conn.redis.getdel(oidcStateKey(q.state));
    if (!raw) return this.fail(req, reply, 'expired');
    if (cookieState !== q.state || q.error || !q.code) return this.fail(req, reply, 'failed');
    const st = JSON.parse(raw) as StoredState;
    let claims;
    try {
      claims = await this.provider.exchangeCode({
        code: q.code,
        redirectUri: st.redirectUri,
        nonce: st.nonce,
        codeVerifier: st.verifier,
      });
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'oidc: 코드 교환·id_token 검증 실패');
      return this.fail(req, reply, 'failed');
    }
    // M3·M4 보안 중간 5 · D-AUTH01: 게스트 거부, 허용 그룹이 있으면 그 그룹 구성원만 (그룹 수 초과로 모르면 거부)
    if (this.config.LIBRO_AUTH_OIDC_BLOCK_GUESTS && claims.guest)
      return this.fail(req, reply, 'not_allowed');
    const allowedGroups = this.config.LIBRO_AUTH_OIDC_ALLOWED_GROUPS;
    if (
      allowedGroups.length &&
      !(claims.groups ?? []).some((g) => allowedGroups.includes(g.toLowerCase()))
    )
      return this.fail(req, reply, 'not_allowed');
    const { rows } = await this.db.execute<{ id: string }>(
      sql`SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1`,
    );
    const ws = rows[0]?.id;
    if (!ws) return this.fail(req, reply, 'failed');
    let userId: string;
    try {
      userId = (
        await this.db.transaction((tx) =>
          linkOidcUser(tx, ws, this.provider!.providerName, claims, {
            // AUTH-02 같은 이메일의 시드 계정에 oid를 붙이는 것은 개발 환경 한정 (보안 낮음 10: 더미 로그인이 켜졌을 때만)
            allowEmailLink: this.config.LIBRO_DEV_LOGIN && this.config.NODE_ENV !== 'production',
          }),
        )
      ).userId;
    } catch (err) {
      if (err instanceof DomainError && err.code === 'CONFLICT')
        return this.fail(req, reply, 'conflict');
      throw err;
    }
    if (!(await primaryWorkspaceOf(this.db, userId))) return this.fail(req, reply, 'deactivated');
    const { refreshToken } = await this.sessions.create(userId, {
      device: req.headers['user-agent'],
      ip: req.ip,
    });
    setRefreshCookie(this.config, req, reply, refreshToken);
    const base = requestBasePath(this.config, req);
    reply.header('cache-control', 'no-store').redirect(`${base}${st.returnTo.slice(1)}`, 302);
  }

  private fail(req: FastifyRequest, reply: FastifyReply, code: OidcErrorCode) {
    const base = requestBasePath(this.config, req);
    reply.header('cache-control', 'no-store').redirect(`${base}login?sso_error=${code}`, 302);
  }

  /**
   * redirect_uri = 웹 origin + base + api/v1/auth/oidc/callback. origin은 요청 Host가 허용 목록(LIBRO_WEB_ORIGIN·EXTRA)에
   * 있으면 그것, 아니면 LIBRO_WEB_ORIGIN (Host 위조로 다른 주소를 만들 수 없다)
   */
  private callbackUrl(req: FastifyRequest): string {
    const candidate = `${req.protocol}://${req.host}`;
    const origin = this.config.allowedOrigins.includes(candidate)
      ? candidate
      : this.config.LIBRO_WEB_ORIGIN;
    return `${origin}${requestBasePath(this.config, req)}api/v1/auth/oidc/callback`;
  }
}
