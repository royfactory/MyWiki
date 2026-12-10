import { DomainError } from '../errors/domain-error.js';

/**
 * ADM-05 CSRF: 쿠키(Refresh)를 만들거나 쓰는 경로(/auth/login, /auth/refresh, /auth/logout)는 우리 웹에서 온 요청만.
 * Origin이 있으면 허용 목록에 있어야 하고, 없으면 Sec-Fetch-Site가 cross-site가 아니어야 한다.
 * 둘 다 없으면 운영에서는 거절, 개발에서는 도구 호출을 위해 허용. 개발에서는 루프백 origin도 받는다.
 */
export function checkSameOrigin(
  headers: Record<string, string | string[] | undefined>,
  allowedOrigins: readonly string[],
  production: boolean,
): boolean {
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  if (origin)
    return (
      allowedOrigins.includes(origin) ||
      (!production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
    );
  const site =
    typeof headers['sec-fetch-site'] === 'string' ? headers['sec-fetch-site'] : undefined;
  if (site) return site === 'same-origin' || site === 'same-site' || site === 'none';
  return !production;
}

export function assertSameOrigin(
  headers: Record<string, string | string[] | undefined>,
  allowedOrigins: readonly string[],
  production: boolean,
): void {
  if (!checkSameOrigin(headers, allowedOrigins, production))
    throw new DomainError('FORBIDDEN', '허용되지 않은 출처의 요청입니다');
}
