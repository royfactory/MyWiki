import { pino, stdSerializers, type DestinationStream } from 'pino';
import type { ServerRole } from '@libro/shared';
import { currentRequestContext } from './request-context.js';

/**
 * 구조화 로그 (04 §11.4). 토큰·비밀번호·티켓·본문은 남기지 않는다.
 * 키 이름으로 가리고(SECRET_KEYS), 문자열 안의 Bearer·ticket·서명 URL 쿼리도 지운다.
 */
export const REDACTED = '[redacted]';
const norm = (k: string) => k.toLowerCase().replace(/[-_]/g, '');
const SECRET_KEYS = new Set(
  [
    'password',
    'token',
    'accessToken',
    'refreshToken',
    'idToken',
    'ticket',
    'secret',
    'clientSecret',
    'authorization',
    'cookie',
    'setCookie',
    'apiKey',
    'secretKey',
    'accessKey',
    'internalToken',
    'sig',
    // 본문 (ydoc, contentJson, textContent, 요청 본문)
    'contentJson',
    'textContent',
    'content',
    'body',
    'text',
    'ydocState',
    'update',
    'payload',
    'uploadUrl',
    'downloadUrl',
    'signedUrl',
    'headers',
  ].map(norm),
);

export function scrubString(s: string): string {
  return s
    .replace(
      /(https?:\/\/[^\s"'?#]+)\?[^\s"'#]*(?:x-amz-|signature=|token=|ticket=)[^\s"'#]*/gi,
      `$1?${REDACTED}`,
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, `Bearer ${REDACTED}`)
    .replace(/([?&](?:ticket|token|cursor_token|sig)=)[^&#\s"']*/gi, `$1${REDACTED}`);
}

export function scrubLogObject(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 8 || seen.has(value)) return '[truncated]';
  seen.add(value);
  if (value instanceof Error) return scrubLogObject(stdSerializers.err(value), depth + 1, seen);
  if (value instanceof Date) return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `[${value.byteLength} bytes]`;
  if (Array.isArray(value)) return value.map((v) => scrubLogObject(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value))
    out[k] = SECRET_KEYS.has(norm(k)) ? REDACTED : scrubLogObject(v, depth + 1, seen);
  return out;
}

export function createLogger(role: ServerRole, level: string, destination?: DestinationStream) {
  return pino(
    {
      level,
      base: { role },
      messageKey: 'msg',
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: (obj) => scrubLogObject(obj) as Record<string, unknown>,
      },
      mixin() {
        const ctx = currentRequestContext();
        if (!ctx) return {};
        return {
          requestId: ctx.requestId,
          ...(ctx.userId ? { userId: ctx.userId } : {}),
          ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
        };
      },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: REDACTED,
      },
    },
    destination,
  );
}
export type Logger = ReturnType<typeof createLogger>;

/** 요청 로그 URL에서 티켓·토큰 쿼리를 지운다 */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:ticket|token|sig)=)[^&#]*/gi, '$1[redacted]');
}
