import { isInApp, type NavigationPolicy } from './navigation.js';

// 권한 요청은 기본 거부한다 (DESK-01 보안). 웹 앱 안에서 꼭 필요한 것만 허용한다.
// 알림은 브리지(showNotification)로 띄우므로 웹 Notification 권한도 주지 않는다

const ALLOWED_FOR_WEB = new Set([
  // 링크 복사 (navigator.clipboard.writeText)
  'clipboard-sanitized-write',
  // 이미지 라이트박스 전체 화면
  'fullscreen',
]);

export function isPermissionAllowed(
  permission: string,
  requestingUrl: string | undefined,
  p: Pick<NavigationPolicy, 'webOrigin' | 'basePath'>,
): boolean {
  if (!ALLOWED_FOR_WEB.has(permission) || !requestingUrl) return false;
  // permission check handler는 origin만("http://host:port") 넘기고, 요청 핸들러는 전체 URL을 넘긴다
  let u: URL;
  try {
    u = new URL(requestingUrl);
  } catch {
    return false;
  }
  if (requestingUrl === u.origin || requestingUrl === `${u.origin}/`)
    return u.origin === p.webOrigin;
  return isInApp(u, p);
}
