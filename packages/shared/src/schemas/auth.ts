import { z } from 'zod';
import { IsoDateTime, Uuid } from './common.js';
import { MeDto } from './me.js';

/** POST /auth/login (AUTH-01, LIBRO_DEV_LOGIN=true일 때만) */
export const LoginBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254)),
  password: z.string().min(1).max(200),
});
export type LoginBody = z.input<typeof LoginBody>;

/**
 * 로그인·토큰 갱신 응답. Refresh 토큰은 HttpOnly 쿠키(`libro_rt`, Path={base}api/v1/auth)로만 준다.
 * Access 토큰은 메모리에 두고 `Authorization: Bearer`로 보낸다 (04 §8.1)
 */
export const SessionResponse = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: IsoDateTime,
  user: MeDto,
});
export type SessionResponse = z.infer<typeof SessionResponse>;

/** GET /me/sessions 항목 (AUTH-03) */
export const SessionDto = z.object({
  id: Uuid,
  device: z.string().nullable(),
  ip: z.string().nullable(),
  lastSeenAt: IsoDateTime,
  createdAt: IsoDateTime,
  current: z.boolean(),
});
export type SessionDto = z.infer<typeof SessionDto>;

export const SessionListResponse = z.object({ items: z.array(SessionDto) });
export type SessionListResponse = z.infer<typeof SessionListResponse>;

/** DELETE /me/sessions (현재 기기 빼고 모두) 응답 */
export const RevokeSessionsResponse = z.object({ revoked: z.number().int().nonnegative() });
export type RevokeSessionsResponse = z.infer<typeof RevokeSessionsResponse>;

/** Refresh 쿠키 이름 */
export const REFRESH_COOKIE = 'libro_rt';

/**
 * GET /auth/config (public) — 로그인 화면 버튼 표시용 (AUTH-01·02).
 * oidc.startUrl = `{base}api/v1/auth/oidc/start` (웹은 `?returnTo=/경로`를 붙여 이동한다. returnTo는 base 기준 경로)
 */
export const AuthConfigResponse = z.object({
  devLogin: z.boolean(),
  oidc: z.object({
    enabled: z.boolean(),
    provider: z.enum(['entra', 'mock-oidc']).nullable(),
    startUrl: z.string().nullable(),
  }),
  /** 로그인 화면 표시용 (워크스페이스 하나, 공개해도 되는 이름·로고만). 로고는 서명 URL, 없으면 null */
  workspace: z.object({ name: z.string(), logoUrl: z.string().nullable() }).nullable().optional(),
});
export type AuthConfigResponse = z.infer<typeof AuthConfigResponse>;

/** GET /auth/oidc/start?returnTo= — returnTo는 `/`로 시작하는 앱 안 경로만(그 밖은 무시하고 `/`) */
export const OidcStartQuery = z.object({ returnTo: z.string().max(2000).optional() });

/**
 * GET /auth/oidc/callback 결과는 웹으로 302: 성공 `{base}{returnTo}` (Refresh 쿠키 설정됨 → 웹은 /auth/refresh로 시작),
 * 실패 `{base}login?sso_error=<OIDC_ERROR_CODES>`
 */
/** not_allowed: 게스트 계정이거나 허용 그룹(D-AUTH01)에 없음 */
export const OIDC_ERROR_CODES = [
  'failed',
  'expired',
  'deactivated',
  'conflict',
  'disabled',
  'not_allowed',
] as const;
export type OidcErrorCode = (typeof OIDC_ERROR_CODES)[number];
