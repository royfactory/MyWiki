// ADM-04 웹 문서(index.html·정적 파일) 보안 헤더. serve-proxied(개발 VM 5280)가 붙인다.
// TODO(shared): 세아위브처럼 정책을 @libro/shared webSecurityHeaders()로 옮겨 운영 호스팅(nginx 등)과 한 곳에서 관리한다.
// API 응답 헤더는 서버(helmet)가 따로 붙인다.

export const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

const unique = (xs) => [...new Set(xs.filter(Boolean))];

/**
 * @param {{ https: boolean, host?: string, storageOrigins?: string[], dev?: boolean }} o
 *  host: 지금 요청의 Host. 같은 origin WebSocket(ws/wss)을 connect-src에 명시한다(오래된 Safari는 'self'로 ws를 허용하지 않음)
 */
export function contentSecurityPolicy(o) {
  const safeHost = o.host && /^[\w.:-]+$/.test(o.host) ? o.host : null;
  const sameWs = safeHost ? [`${o.https ? 'wss' : 'ws'}://${safeHost}`] : [];
  const directives = [
    ['default-src', ["'self'"]],
    // 인라인 스크립트·eval 금지 (테마 초기화도 파일 /theme-init.js). 편집기는 HTML 문자열을 만들지 않는다
    ['script-src', ["'self'"]],
    // React style 속성·Tiptap·Radix 위치 계산이 인라인 style을 쓴다
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', unique(["'self'", 'data:', 'blob:', ...(o.storageOrigins ?? [])])],
    ['media-src', unique(["'self'", 'blob:', ...(o.storageOrigins ?? [])])],
    ['font-src', ["'self'", 'data:']],
    [
      'connect-src',
      unique(["'self'", ...sameWs, ...(o.storageOrigins ?? []), ...(o.dev ? ['ws:', 'wss:'] : [])]),
    ],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['frame-src', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
  ];
  const out = directives.map(([k, v]) => `${k} ${v.join(' ')}`);
  if (o.https) out.push('upgrade-insecure-requests');
  return out.join('; ');
}

/** 응답 헤더 전체 (이름은 소문자) */
export function securityHeaders(o) {
  return {
    'content-security-policy': contentSecurityPolicy(o),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    ...(o.https ? { 'strict-transport-security': HSTS_VALUE } : {}),
  };
}
