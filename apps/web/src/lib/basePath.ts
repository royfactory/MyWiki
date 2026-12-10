// UX-08 하위 경로(예: https://<cloudfront>/code/ports/5280/)에서도 동작하기 위한 **모든 URL의 출발점**.
// 기준은 빌드 시 정한 Vite `base`(LIBRO_BASE_PATH) = import.meta.env.BASE_URL. 절대 경로 '/api'를 직접 쓰지 않는다.

/** 끝 슬래시가 있는 기준 경로. 루트면 "/" */
export const BASE = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

/** 끝 슬래시 없는 기준 경로. 루트면 "" (React Router basename) */
export const BASE_PATH = BASE.replace(/\/$/, '');

const rel = (p: string) => p.replace(/^\/+/, '');

/** 앱 안 경로("/p/<id>") → 실제 주소 경로("/code/ports/5280/p/<id>") */
export const appPath = (path: string) => `${BASE}${rel(path)}`;

/** 공유용 전체 URL (링크 복사) */
export const appUrl = (path: string, origin = location.origin) => `${origin}${appPath(path)}`;

/** REST: apiUrl('/auth/login') → "{base}api/v1/auth/login" */
export const apiUrl = (path: string) => `${BASE}api/v1/${rel(path)}`;

/** public 자산 ("fonts/…") */
export const assetUrl = (path: string) => `${BASE}${rel(path)}`;

/**
 * WebSocket URL: 지금 origin의 ws/wss + base + 경로. 이벤트 WS는 'rt', 공동 편집은 'collab'
 * wsUrl('rt', { ticket, cursor: 10 }) → "wss://host/code/ports/5280/rt?ticket=…&cursor=10"
 */
export function wsUrl(
  path: 'rt' | 'collab',
  query?: Record<string, string | number>,
  loc: Pick<Location, 'protocol' | 'host'> = location,
): string {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  const qs = query
    ? `?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`
    : '';
  return `${scheme}//${loc.host}${BASE}${path}${qs}`;
}

/** 주소창 경로에서 base를 뗀 앱 경로 (마지막 위치 기억 등) */
export function stripBase(pathname: string): string {
  if (BASE !== '/' && pathname.startsWith(BASE)) return `/${pathname.slice(BASE.length)}`;
  if (BASE_PATH && pathname === BASE_PATH) return '/';
  return pathname;
}

/** 서명된 아바타 경로(UserRef.avatarUrl) → 이 화면에서 쓸 주소 */
export const avatarSrc = (url: string | null | undefined) => (url ? viaBasePath(url) : null);

const S3_DEV_PORT = String(import.meta.env.LIBRO_PUBLIC_S3_PORT ?? '8433');

/**
 * 서버가 준 절대 URL(서명 다운로드·업로드)이 내부 주소(localhost:4200·8433)면 이 화면의 프록시 경로로 바꾼다.
 * 하위 경로 프록시(5280) 뒤에서 브라우저가 내부 주소에 닿지 못하기 때문. 같은 origin 상대 경로는 base를 붙인다.
 * (QA B4) <img src>가 따라가는 302는 여기서 바꿀 수 없다 — 서버가 Location을 같은 origin `{base}s3/…`로 준다
 */
export function viaBasePath(url: string): string {
  if (url.startsWith('/') && !url.startsWith('//')) {
    if (BASE !== '/' && url.startsWith(BASE)) return url;
    return url.startsWith('/api/') || url.startsWith('/s3/') ? `${BASE}${url.slice(1)}` : url;
  }
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      const path = `${u.pathname}${u.search}`;
      if (u.pathname.startsWith('/api/')) return `${BASE}${path.slice(1)}`;
      // 개발 스토리지(SeaweedFS, LIBRO_S3_PORT 8433) → {base}s3 중계(serve-proxied s3-proxy)
      if (u.port === S3_DEV_PORT) return `${BASE}s3${path}`;
    }
  } catch {
    // 상대 경로 등은 그대로
  }
  return url;
}
