// 셸 설정 (DESK-01, DESK-04). 값은 빌드할 때 넣고(scripts/build.mjs의 define),
// 개발 실행(패키징 전)일 때만 환경변수로 바꿀 수 있다. 설치된 앱은 환경변수로 다른 주소를 로드하지 않는다.
// 설치된 앱(packaged)은 https만 받는다. http 루프백은 개발 실행과 E2E에서만 허용한다

export interface ShellConfig {
  /** 웹 앱 origin (LIBRO_WEB_ORIGIN). 브리지는 이 origin + basePath 안의 최상위 프레임에만 응답한다 */
  webOrigin: string;
  /** 웹 앱 base path (LIBRO_DESKTOP_BASE_PATH, 웹 빌드의 LIBRO_BASE_PATH와 같은 값). 앞뒤 슬래시 */
  basePath: string;
  /** webOrigin + basePath. 처음 여는 주소이고, 페이지 주소는 여기에 `p/<id>`를 붙인다 */
  appUrl: string;
  /** 로그인(SSO, OIDC) 때문에 창 안에서 이동을 허용할 origin. 브리지는 응답하지 않는다 */
  authOrigins: string[];
  /** 자동 업데이트 피드 (generic). 없으면 업데이트 확인을 하지 않는다 */
  updateFeed: string | null;
}

export type ConfigKey =
  | 'LIBRO_WEB_ORIGIN'
  | 'LIBRO_DESKTOP_BASE_PATH'
  | 'LIBRO_DESKTOP_AUTH_ORIGINS'
  | 'LIBRO_DESKTOP_UPDATE_FEED';

export const CONFIG_KEYS: readonly ConfigKey[] = [
  'LIBRO_WEB_ORIGIN',
  'LIBRO_DESKTOP_BASE_PATH',
  'LIBRO_DESKTOP_AUTH_ORIGINS',
  'LIBRO_DESKTOP_UPDATE_FEED',
];

export interface ConfigSource {
  built: Partial<Record<ConfigKey, string>>;
  env: Partial<Record<string, string | undefined>>;
  packaged: boolean;
}

/** 개발 기본값: 웹 Vite 개발 서버 (04 §11.1) */
const DEV_WEB_ORIGIN = 'http://localhost:5273';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function checkUrl(raw: string, packaged: boolean, what: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`${what}: URL이 아닙니다: ${raw}`);
  }
  const ok =
    u.protocol === 'https:' || (!packaged && u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  if (!ok) throw new Error(`${what}: 허용하지 않는 주소입니다(설치 파일은 https만): ${raw}`);
  if (u.username || u.password) throw new Error(`${what}: 계정 정보를 넣을 수 없습니다: ${raw}`);
  return u;
}

export function normalizeOrigin(raw: string, packaged: boolean, what = 'origin'): string {
  const u = checkUrl(raw, packaged, what);
  if (u.pathname !== '/' || u.search || u.hash)
    throw new Error(`${what}: origin만 넣습니다(경로는 LIBRO_DESKTOP_BASE_PATH): ${raw}`);
  return u.origin;
}

/** "/code/ports/5280" → "/code/ports/5280/" (웹 vite.config normalizeBase와 같은 규칙). 이상한 글자는 거부 */
export function normalizeBasePath(raw: string | undefined): string {
  const v = (raw ?? '/').trim() || '/';
  const p = `/${v.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(p) || p.split('/').some((s) => s === '..' || s === '.'))
    throw new Error(`LIBRO_DESKTOP_BASE_PATH: 허용하지 않는 경로입니다: ${raw}`);
  return p;
}

export function resolveConfig({ built, env, packaged }: ConfigSource): ShellConfig {
  const pick = (k: ConfigKey): string | undefined => {
    const v = (!packaged ? env[k] : undefined) ?? built[k];
    return v && v.trim() !== '' ? v.trim() : undefined;
  };
  const rawOrigin = pick('LIBRO_WEB_ORIGIN');
  if (!rawOrigin && packaged)
    throw new Error('LIBRO_WEB_ORIGIN이 설치 파일에 들어 있지 않습니다 (scripts/package.mjs)');
  const webOrigin = normalizeOrigin(rawOrigin ?? DEV_WEB_ORIGIN, packaged, 'LIBRO_WEB_ORIGIN');
  const basePath = normalizeBasePath(pick('LIBRO_DESKTOP_BASE_PATH'));
  const authOrigins = [
    ...new Set(
      (pick('LIBRO_DESKTOP_AUTH_ORIGINS') ?? '')
        .split(',')
        .filter((s) => s.trim() !== '')
        .map((s) => normalizeOrigin(s, packaged, 'LIBRO_DESKTOP_AUTH_ORIGINS'))
        .filter((o) => o !== webOrigin),
    ),
  ];
  const feed = pick('LIBRO_DESKTOP_UPDATE_FEED');
  return {
    webOrigin,
    basePath,
    appUrl: `${webOrigin}${basePath}`,
    authOrigins,
    updateFeed: feed ? checkUrl(feed, packaged, 'LIBRO_DESKTOP_UPDATE_FEED').href : null,
  };
}

/** 로그에 남길 주소: origin + 경로만 (쿼리·조각에 토큰이 있을 수 있다) */
export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:'
      ? `${u.origin}${u.pathname}`
      : `${u.protocol}…`;
  } catch {
    return '(잘못된 URL)';
  }
}
