// AUTH-01 로그인 후 마지막으로 보던 곳으로. 앱 안 경로만 저장한다(외부 주소로 보내는 open redirect 방지)
const KEY = 'libro.lastLocation';

export const isAppPath = (p: string) =>
  p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\') && p !== '/login';

export function saveLastLocation(path: string) {
  if (!isAppPath(path)) return;
  try {
    localStorage.setItem(KEY, path);
  } catch {
    // 무시
  }
}

export function readLastLocation(): string | null {
  try {
    const v = localStorage.getItem(KEY);
    return v && isAppPath(v) ? v : null;
  } catch {
    return null;
  }
}
