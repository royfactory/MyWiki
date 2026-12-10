// DESK-01 이동 규칙 (순수 함수). 허용 범위는 웹 앱 origin + base path다(04 §3.2).
// 같은 origin이라도 base path 밖이면 앱 밖으로 본다. origin 비교는 http(s) URL만 한다 —
// blob:·filesystem:·data: 등은 origin이 같아 보여도 막는다

export type NavigationDecision = 'allow' | 'external' | 'block';

export interface NavigationPolicy {
  webOrigin: string;
  /** 앞뒤 슬래시가 있는 base path */
  basePath: string;
  authOrigins: readonly string[];
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const isHttp = (u: URL) => u.protocol === 'https:' || u.protocol === 'http:';

/** 웹 앱 안 주소인지 (origin 같고 base path 아래, 계정 정보 없음) */
export function isInApp(url: string | URL, p: Pick<NavigationPolicy, 'webOrigin' | 'basePath'>) {
  const u = typeof url === 'string' ? parse(url) : url;
  if (!u || !isHttp(u) || u.username || u.password || u.origin !== p.webOrigin) return false;
  return u.pathname.startsWith(p.basePath) || `${u.pathname}/` === p.basePath;
}

/** 최상위 창 이동(will-navigate, will-redirect) */
export function decideNavigation(url: string, p: NavigationPolicy): NavigationDecision {
  const u = parse(url);
  if (!u) return 'block';
  if (isInApp(u, p)) return 'allow';
  if (isHttp(u) && p.authOrigins.includes(u.origin) && !u.username && !u.password) return 'allow';
  return isExternalOpenable(u) ? 'external' : 'block';
}

/** iframe 이동(will-frame-navigate): 웹 앱 안과 about:blank·srcdoc만. 밖은 열지 않는다 (웹 CSP도 frame-src 'none') */
export function decideFrameNavigation(url: string, p: NavigationPolicy): 'allow' | 'block' {
  if (url === 'about:blank' || url === 'about:srcdoc') return 'allow';
  return isInApp(url, p) ? 'allow' : 'block';
}

export type WindowOpenDecision = 'new-window' | 'download' | 'external' | 'block';

/**
 * 새 창 요청(target=_blank, window.open, Ctrl/Cmd+클릭).
 * - 웹 앱 화면 주소 → 셸의 새 창 (DESK-03). 같은 세션을 쓴다
 * - 웹 앱의 API·파일 주소(`{base}api/`, `{base}s3/`) → 내려받기 (빈 창을 만들지 않는다)
 * - 밖 → 기본 브라우저 (http(s)·mailto만)
 * 요청한 쪽이 웹 앱이 아니면(referrer가 있는데 앱 밖) 막는다
 */
export function decideWindowOpen(
  url: string,
  p: NavigationPolicy,
  referrerUrl = '',
): WindowOpenDecision {
  const u = parse(url);
  if (!u) return 'block';
  if (referrerUrl !== '' && !isInApp(referrerUrl, p)) {
    // 로그인 IdP 등 앱 밖 페이지가 여는 창: 외부 브라우저로만
    return isExternalOpenable(u) && !isInApp(u, p) ? 'external' : 'block';
  }
  if (isInApp(u, p)) {
    const rest = u.pathname.slice(p.basePath.length);
    return /^(api|s3)\//.test(rest) ? 'download' : 'new-window';
  }
  return isExternalOpenable(u) ? 'external' : 'block';
}

/** 기본 브라우저(shell.openExternal)로 넘겨도 되는 주소. file:, javascript:, 사내 앱 스킴 등은 넘기지 않는다 */
export function isExternalOpenable(u: URL | string): boolean {
  const url = typeof u === 'string' ? parse(u) : u;
  if (!url) return false;
  if (url.protocol === 'mailto:') return true;
  return isHttp(url) && !url.username && !url.password;
}

/** IPC를 보낸 프레임이 웹 앱(최상위 프레임, 허용 범위)인지. 로그인 페이지·iframe에는 브리지가 응답하지 않는다 */
export function isTrustedSender(
  frame: { url: string; isMainFrame: boolean } | null | undefined,
  p: Pick<NavigationPolicy, 'webOrigin' | 'basePath'>,
): boolean {
  return !!frame && frame.isMainFrame && isInApp(frame.url, p);
}

/** 웹 앱 주소에서 페이지 ID (`{base}p/<uuid>`). 메뉴 "이 페이지를 새 창에서"가 쓴다 */
export function pageIdFromAppUrl(
  url: string,
  p: Pick<NavigationPolicy, 'webOrigin' | 'basePath'>,
): string | null {
  const u = parse(url);
  if (!u || !isInApp(u, p)) return null;
  const m = /^p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(
    u.pathname.slice(p.basePath.length),
  );
  return m ? m[1]!.toLowerCase() : null;
}
