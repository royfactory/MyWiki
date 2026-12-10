import { REFRESH_COOKIE, TIMINGS } from '@libro/shared';
/** 요청이 붙여 온 base path (rewriteUrl이 뗀 접두사 → X-Forwarded-Prefix(허용 목록) → LIBRO_BASE_PATH) */
export function requestBasePath(config, req) {
    const fwd = req.headers['x-forwarded-prefix'];
    const forwarded = typeof fwd === 'string'
        ? config.basePrefixes.find((p) => p === `${fwd.replace(/\/$/, '')}/`)
        : undefined;
    return req.basePrefix ?? forwarded ?? config.LIBRO_BASE_PATH;
}
/** Refresh 쿠키 Path = base + api/v1/auth (04 §8.1) */
export const refreshCookiePath = (config, req) => `${requestBasePath(config, req)}api/v1/auth`;
export function setRefreshCookie(config, req, reply, token) {
    reply.setCookie(REFRESH_COOKIE, token, {
        httpOnly: true,
        secure: config.LIBRO_COOKIE_SECURE,
        sameSite: 'lax',
        path: refreshCookiePath(config, req),
        maxAge: Math.floor(TIMINGS.refreshTokenTtlMs / 1000),
    });
}
export function clearRefreshCookie(config, req, reply) {
    reply.clearCookie(REFRESH_COOKIE, {
        path: refreshCookiePath(config, req),
        httpOnly: true,
        secure: config.LIBRO_COOKIE_SECURE,
        sameSite: 'lax',
    });
}
//# sourceMappingURL=refresh-cookie.js.map