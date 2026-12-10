import { ErrorResponse, SessionResponse } from '@libro/shared';
import { apiUrl } from '../lib/basePath';

// REST 클라이언트 (04 §8.1, AUTH-03)
// - Access 토큰은 메모리에만 둔다(저장소에 두지 않음). Refresh는 HttpOnly 쿠키(Path {base}api/v1/auth)
// - 401이면 토큰을 한 번만 갱신하고 다시 시도한다. 갱신 요청은 동시에 하나만 보낸다(rotation이라 둘이면 재사용 감지)

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** 서버에 닿지 못함 (오프라인 등) */
  get isNetwork() {
    return this.status === 0;
  }
}

let accessToken: string | null = null;
let refreshing: Promise<SessionResponse | null> | null = null;
const listeners = new Set<(s: SessionResponse | null) => void>();

/** 세션이 생기거나(로그인·갱신) 사라질 때(만료·로그아웃) 알린다 */
export function onSession(fn: (s: SessionResponse | null) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function setSession(s: SessionResponse | null) {
  accessToken = s?.accessToken ?? null;
  listeners.forEach((l) => l(s));
}
export const hasAccessToken = () => accessToken !== null;
/** 직접 fetch해야 하는 곳(아바타 바이트 업로드)만 */
export const getAccessToken = () => accessToken;

/** Refresh 쿠키로 새 Access 토큰. 동시에 불러도 요청은 하나 */
type BootGlobal = {
  __libroBoot?: {
    refresh?: Promise<{ ok: boolean; body: unknown }> | null;
    page?: Promise<{ id: string; body: unknown } | null> | null;
  };
};
/** public/boot-fetch.js가 앱보다 먼저 보낸 요청 결과 (한 번만 쓴다) */
export function takeBoot<K extends 'refresh' | 'page'>(k: K) {
  const b = (globalThis as BootGlobal).__libroBoot;
  const v = b?.[k] ?? null;
  if (b) b[k] = null;
  return v as NonNullable<BootGlobal['__libroBoot']>[K] | null;
}

export function refreshSession(): Promise<SessionResponse | null> {
  refreshing ??= (async () => {
    // NFR-01 첫 refresh는 boot-fetch.js가 이미 보냈으면 그 결과를 쓴다 (Refresh 토큰은 한 번만 쓸 수 있다)
    const boot = takeBoot('refresh');
    if (boot) {
      try {
        const r = await boot;
        return r.ok ? SessionResponse.parse(r.body) : null;
      } catch {
        // 아래에서 직접 다시
      }
    }
    try {
      const res = await fetch(apiUrl('/auth/refresh'), {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!res.ok) return null;
      return SessionResponse.parse(await res.json());
    } catch {
      return null;
    }
  })()
    .then((s) => {
      setSession(s);
      return s;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function toError(res: Response): Promise<ApiError> {
  // M3 검토: 429는 Retry-After(초)를 details.retryAfter로 넘겨 공통 문구가 "N초 뒤"를 말하게 한다
  const retry = Number(res.headers.get('retry-after'));
  const extra =
    res.status === 429 && Number.isFinite(retry) && retry > 0 ? { retryAfter: retry } : {};
  try {
    const body = ErrorResponse.parse(await res.json());
    return new ApiError(res.status, body.error.code, body.error.message, {
      ...body.error.details,
      ...extra,
    });
  } catch {
    return new ApiError(
      res.status,
      res.status === 503 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL',
      res.statusText,
    );
  }
}

export interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/**
 * api('GET', '/bootstrap'). 응답 파싱은 호출하는 쪽이 @libro/shared Zod로 한다(api/queries.ts).
 * /auth/* 는 401이어도 갱신하지 않는다(로그인 실패·갱신 실패를 그대로 돌려준다)
 */
export async function api<T = unknown>(
  method: string,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const send = () =>
    fetch(apiUrl(path), {
      method,
      credentials: 'same-origin',
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...opts.headers,
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && !path.startsWith('/auth/')) {
      const s = await refreshSession();
      if (s) res = await send();
    }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'network error');
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function login(email: string, password: string): Promise<SessionResponse> {
  const s = SessionResponse.parse(await api('POST', '/auth/login', { body: { email, password } }));
  setSession(s);
  return s;
}

export async function logout(): Promise<void> {
  try {
    await api('POST', '/auth/logout');
  } catch {
    // 서버가 실패해도 이 기기에서는 로그아웃한다
  } finally {
    setSession(null);
  }
}
