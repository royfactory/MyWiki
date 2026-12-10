// UX-08 · 04 §11.2: 서버는 base path가 붙은 경로(/code/ports/5280/api/v1/…)와 안 붙은 경로(/api/v1/…)를 모두 받는다.
// 앞단 프록시가 접두사를 떼는지와 무관하게 동작해야 한다.

/** 접두사(`/a/b/`)를 떼어 낸 경로와 뗀 접두사. 없으면 prefix=null */
export function stripBasePath(
  path: string,
  prefixes: readonly string[],
): { path: string; prefix: string | null } {
  for (const p of prefixes) {
    const bare = p.slice(0, -1); // '/code/ports/5280'
    if (path === bare || path.startsWith(p)) return { path: `/${path.slice(p.length)}`, prefix: p };
  }
  return { path, prefix: null };
}

/** 쿼리를 보존하며 URL 앞의 base path를 뗀다 (Fastify rewriteUrl용) */
export function rewriteUrl(url: string, prefixes: readonly string[]): string {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.slice(0, q);
  const rest = q === -1 ? '' : url.slice(q);
  return stripBasePath(path, prefixes).path + rest;
}

/** 원격 주소가 루프백인가 (같은 기기의 개발 프록시 serve-proxied) */
export function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return a === '::1' || /^127\./.test(a);
}

/**
 * 요청 문맥의 base path 접두사를 한 곳에서 정한다 (QA B4·UX-08). 서명 URL·스토리지 302·쿠키 Path·OIDC redirect가 모두 이것을 쓴다.
 * 1) 경로에 붙어 온 접두사  2) 없으면 `X-Forwarded-Prefix` — 믿는 프록시(LIBRO_TRUST_PROXY 설정)이거나 원격 주소가 루프백일 때만,
 *    값은 허용 base 목록(LIBRO_BASE_PATH·LIBRO_PROXIED_BASE_PATH 중 '/'가 아닌 것)에 있는 것만. 3) 둘 다 없으면 null
 */
export function resolveBasePrefix(o: {
  pathPrefix: string | null;
  forwardedPrefix: string | string[] | undefined;
  remoteAddress: string | undefined;
  trustProxy: false | number | string[];
  allowed: readonly string[];
}): string | null {
  if (o.pathPrefix) return o.pathPrefix;
  const fwd = Array.isArray(o.forwardedPrefix) ? o.forwardedPrefix[0] : o.forwardedPrefix;
  if (typeof fwd !== 'string' || !fwd.trim()) return null;
  if (o.trustProxy === false && !isLoopback(o.remoteAddress)) return null;
  const norm = `/${fwd.trim().split('/').filter(Boolean).join('/')}/`;
  return o.allowed.includes(norm) ? norm : null;
}
