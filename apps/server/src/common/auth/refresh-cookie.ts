import { REFRESH_COOKIE, TIMINGS } from '@libro/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../../config.js';

type CookieConfig = Pick<Config, 'basePrefixes' | 'LIBRO_BASE_PATH' | 'LIBRO_COOKIE_SECURE'>;

/** 요청의 base path (api.ts onRequest가 resolveBasePrefix로 정한 req.basePrefix → LIBRO_BASE_PATH) */
export function requestBasePath(config: CookieConfig, req: FastifyRequest): string {
  return req.basePrefix ?? config.LIBRO_BASE_PATH;
}

/** Refresh 쿠키 Path = base + api/v1/auth (04 §8.1) */
export const refreshCookiePath = (config: CookieConfig, req: FastifyRequest) =>
  `${requestBasePath(config, req)}api/v1/auth`;

export function setRefreshCookie(
  config: CookieConfig,
  req: FastifyRequest,
  reply: FastifyReply,
  token: string,
) {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.LIBRO_COOKIE_SECURE,
    sameSite: 'lax',
    path: refreshCookiePath(config, req),
    maxAge: Math.floor(TIMINGS.refreshTokenTtlMs / 1000),
  });
}

export function clearRefreshCookie(config: CookieConfig, req: FastifyRequest, reply: FastifyReply) {
  reply.clearCookie(REFRESH_COOKIE, {
    path: refreshCookiePath(config, req),
    httpOnly: true,
    secure: config.LIBRO_COOKIE_SECURE,
    sameSite: 'lax',
  });
}
