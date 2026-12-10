// 03 BLK-03 링크 href 허용 목록: http, https, mailto, 내부 경로만.

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * 허용되는 링크인가.
 * - 절대 URL: http/https/mailto
 * - 내부 경로: `/`로 시작(프로토콜 상대 `//`, 역슬래시 우회 `/\` 제외) 또는 `#`(블록 앵커)
 * 제어 문자·공백으로 프로토콜을 숨기는 경우(`java\tscript:`)도 막는다.
 */
export function isAllowedHref(href: unknown): href is string {
  if (typeof href !== 'string') return false;
  const v = href.trim();
  if (!v || v.length > 2048) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(v)) return false;
  if (v.startsWith('#')) return true;
  if (v.startsWith('/')) return !v.startsWith('//') && !v.startsWith('/\\');
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return false;
  }
  return ALLOWED_PROTOCOLS.has(url.protocol);
}

/** 북마크처럼 바깥 주소만 받는 곳: http/https 절대 URL */
export function isExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !isAllowedHref(url)) return false;
  return /^https?:\/\//i.test(url.trim());
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * 내부 페이지 링크(`…/p/<pageId>`, `#b-<blockId>` 포함)에서 pageId를 꺼낸다. 아니면 null.
 * base path가 붙어 있어도(`/code/ports/5280/p/<id>`) 찾는다. 절대 URL은 `origins`에 있는 곳만.
 */
export function pageIdFromHref(href: string, origins: readonly string[] = []): string | null {
  let path = href;
  if (!href.startsWith('/')) {
    // 절대 URL은 이 서비스 origin(예: 운영 주소, 워크숍 CloudFront)일 때만 내부 링크로 본다
    try {
      const url = new URL(href);
      if (!origins.includes(url.origin)) return null;
      path = url.pathname;
    } catch {
      return null;
    }
  } else if (href.startsWith('//')) return null;
  const m = /\/p\/([^/?#]+)/.exec(path);
  if (!m || !UUID_RE.test(m[1]!)) return null;
  return m[1]!.toLowerCase();
}
