import { isIP } from 'node:net';
import { PROVISIONAL } from '@libro/shared';
import { z } from 'zod';

// 환경변수는 여기서만 읽고 검증한다 (LIBRO_*, .env.example). 다른 곳에서 process.env를 읽지 않는다.

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const unsetIfEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema);
const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

/** base path는 항상 `/…/` 모양으로 맞춘다 (UX-08, 04 §11.2) */
export function normalizeBasePath(v: string): string {
  const parts = v.split('/').filter(Boolean);
  return parts.length ? `/${parts.join('/')}/` : '/';
}
const BasePath = z
  .string()
  .default('/')
  .transform(normalizeBasePath)
  .refine(
    (v) => /^\/([A-Za-z0-9._~-]+\/)*$/.test(v),
    'base path 형식이 아닙니다 (예: /code/ports/5280/)',
  );

/** .env.example의 개발용 값. 운영(NODE_ENV=production)에서 이 값이면 기동하지 않는다 */
export const DEV_VALUES = {
  jwtSecret: 'libro-dev-jwt-secret-change-me-0123456789',
  internalToken: 'libro-dev-internal-token-change-me-0123456789',
  s3AccessKey: 'libro-dev',
  s3SecretKey: 'libro-dev-secret',
  s3Bucket: 'libro-dev',
  smtpUrl: 'smtp://localhost:1026',
  dbPassword: 'libro',
  oidcSecret: 'libro-dev-secret',
} as const;

const TrustProxy = z
  .string()
  .trim()
  .transform((v, ctx): false | number | string[] => {
    if (v === '' || v === 'false') return false;
    if (/^\d+$/.test(v)) return Number(v);
    const list = v
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const bad = list.filter((x) => isIP(x.split('/')[0] ?? '') === 0);
    if (bad.length) {
      ctx.addIssue({
        code: 'custom',
        message: `false, 홉 수, 또는 IP/CIDR 목록이어야 합니다: ${bad.join(', ')}`,
      });
      return z.NEVER;
    }
    return list;
  });

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LIBRO_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  // 포트 (04 §11.1)
  LIBRO_API_PORT: z.coerce.number().int().nonnegative().default(4200),
  LIBRO_GATEWAY_PORT: z.coerce.number().int().nonnegative().default(4201),
  LIBRO_WORKER_PORT: z.coerce.number().int().nonnegative().default(4202),
  LIBRO_COLLAB_PORT: z.coerce.number().int().nonnegative().default(4203),
  /** 운영 포트(헬스)를 열 주소 */
  LIBRO_BIND_HOST: z.string().default('0.0.0.0'),
  // 주소
  LIBRO_BASE_PATH: BasePath,
  /** 워크숍 프록시 화면의 base path. 서버는 이 접두사가 붙은 요청도 받는다 */
  LIBRO_PROXIED_BASE_PATH: unsetIfEmpty(BasePath.optional()),
  LIBRO_WEB_ORIGIN: z.url().default('http://localhost:5273'),
  /**
   * QA2 N2 서버가 만드는 절대 링크(메일·내보내기)의 앱 주소 (전체 URL, 예 `https://host/code/ports/5280/`).
   * 요청 문맥이 없는 worker가 쓴다. 비면 LIBRO_WEB_ORIGIN + (LIBRO_PROXIED_BASE_PATH ?? LIBRO_BASE_PATH). 운영 필수
   */
  LIBRO_PUBLIC_APP_URL: unsetIfEmpty(z.url().optional()),
  LIBRO_EXTRA_WEB_ORIGINS: csv.pipe(z.array(z.url())),
  LIBRO_DATABASE_URL: z.url(),
  LIBRO_REDIS_URL: z.url(),
  /** collab 내부 명령 포트 (127.0.0.1에만 연다, 04 §6.4) */
  LIBRO_COLLAB_INTERNAL_PORT: z.coerce.number().int().nonnegative().default(4213),
  LIBRO_COLLAB_INTERNAL_URL: z.url().default('http://127.0.0.1:4213'),
  /** API → collab 내부 명령 서비스 토큰 (32자 이상) */
  LIBRO_INTERNAL_TOKEN: z.string().min(32),
  LIBRO_TRUST_PROXY: TrustProxy.default(false),
  /** 09 §4.2 `/metrics` Bearer 토큰 (32자 이상). 비우면 /metrics는 404 */
  LIBRO_METRICS_TOKEN: unsetIfEmpty(z.string().min(32).optional()),
  // 인증
  LIBRO_JWT_SECRET: z.string().min(32),
  /** AUTH-01 더미 계정 로그인. 운영에서 켜면 기동 거부 */
  LIBRO_DEV_LOGIN: bool.default(false),
  LIBRO_COOKIE_SECURE: bool.optional(),
  /** M5 보안 M-2 PDF 렌더 Chromium 샌드박스. 비우면 운영 true·개발 false (이 VM은 샌드박스를 못 쓴다) */
  LIBRO_PDF_SANDBOX: unsetIfEmpty(bool.optional()),
  LIBRO_AUTH_OIDC_ISSUER: unsetIfEmpty(z.url().optional()),
  LIBRO_AUTH_OIDC_CLIENT_ID: unsetIfEmpty(z.string().optional()),
  LIBRO_AUTH_OIDC_CLIENT_SECRET: unsetIfEmpty(z.string().optional()),
  LIBRO_AUTH_OIDC_PROVIDER: z.enum(['mock-oidc', 'entra']).default('mock-oidc'),
  /** Entra 테넌트 ID (id_token `tid` 검증, entra면 필수) */
  LIBRO_AUTH_OIDC_TENANT_ID: unsetIfEmpty(z.uuid().optional()),
  /** D-AUTH01 SSO 허용 그룹(쉼표, Entra 그룹 객체 ID). 비면 제한 없음 */
  LIBRO_AUTH_OIDC_ALLOWED_GROUPS: z
    .string()
    .default(PROVISIONAL.oidcAllowedGroups.join(','))
    .transform((v) =>
      v
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
    ),
  /** D-AUTH01 게스트(B2B) 계정 거부 */
  LIBRO_AUTH_OIDC_BLOCK_GUESTS: bool.default(PROVISIONAL.oidcBlockGuests),
  // Provider (02 §5)
  LIBRO_SEARCH_DRIVER: z.enum(['postgres']).default('postgres'),
  LIBRO_STORAGE_DRIVER: z.enum(['s3']).default('s3'),
  LIBRO_S3_ENDPOINT: z.url().default('http://localhost:8433'),
  LIBRO_S3_PUBLIC_ENDPOINT: unsetIfEmpty(z.url().optional()),
  LIBRO_S3_BUCKET: z.string().min(3).default(DEV_VALUES.s3Bucket),
  LIBRO_S3_ACCESS_KEY: z.string().min(1).default(DEV_VALUES.s3AccessKey),
  LIBRO_S3_SECRET_KEY: z.string().min(1).default(DEV_VALUES.s3SecretKey),
  LIBRO_S3_REGION: z.string().default('us-east-1'),
  LIBRO_MAIL_DRIVER: z.enum(['smtp', 'memory']).default('smtp'),
  LIBRO_SMTP_URL: z.string().default(DEV_VALUES.smtpUrl),
  LIBRO_MAIL_FROM: z.string().default('세아리브로 <no-reply@sae-a.test>'),
  LIBRO_MAIL_ALLOWED_DOMAINS: csv.transform((l) => [...new Set(l.map((d) => d.toLowerCase()))]),
});

type Parsed = z.infer<typeof Env>;
export type Config = Omit<Parsed, 'LIBRO_COOKIE_SECURE' | 'LIBRO_PDF_SANDBOX'> & {
  LIBRO_COOKIE_SECURE: boolean;
  LIBRO_PDF_SANDBOX: boolean;
  /** CORS·쿠키·WS Origin 허용 목록 = LIBRO_WEB_ORIGIN + LIBRO_EXTRA_WEB_ORIGINS */
  allowedOrigins: string[];
  /** 서버가 떼어 내는 경로 접두사 (LIBRO_BASE_PATH, LIBRO_PROXIED_BASE_PATH 중 '/'가 아닌 것) */
  basePrefixes: string[];
  /** 메일·내보내기 절대 링크의 앱 주소 (끝이 `/`). `${publicAppUrl}p/<id>` (QA2 N2) */
  publicAppUrl: string;
};

/** QA2 N2 앱 절대 주소: LIBRO_PUBLIC_APP_URL → LIBRO_WEB_ORIGIN + (LIBRO_PROXIED_BASE_PATH ?? LIBRO_BASE_PATH) */
export function publicAppUrl(
  c: Pick<
    Parsed,
    'LIBRO_PUBLIC_APP_URL' | 'LIBRO_WEB_ORIGIN' | 'LIBRO_PROXIED_BASE_PATH' | 'LIBRO_BASE_PATH'
  >,
): string {
  if (c.LIBRO_PUBLIC_APP_URL) {
    const u = new URL(c.LIBRO_PUBLIC_APP_URL);
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/*$/, '/');
  }
  const origin = new URL(c.LIBRO_WEB_ORIGIN).origin;
  const proxied = c.LIBRO_PROXIED_BASE_PATH;
  return `${origin}${proxied && proxied !== '/' ? proxied : c.LIBRO_BASE_PATH}`;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new ConfigError(`환경변수가 올바르지 않습니다 (.env.example 참고):\n${issues}`);
  }
  const c = parsed.data;
  const prod = c.NODE_ENV === 'production';
  if (prod) {
    const issues = productionIssues(c);
    if (issues.length)
      throw new ConfigError(
        `운영 환경에서 쓸 수 없는 설정입니다 (기동 거부):\n${issues.map(([k, w]) => `  - ${k}: ${w}`).join('\n')}`,
      );
  }
  const basePrefixes = [...new Set([c.LIBRO_BASE_PATH, c.LIBRO_PROXIED_BASE_PATH ?? '/'])]
    .filter((p) => p !== '/')
    .sort((a, b) => b.length - a.length);
  return {
    ...c,
    LIBRO_COOKIE_SECURE: c.LIBRO_COOKIE_SECURE ?? prod,
    LIBRO_PDF_SANDBOX: c.LIBRO_PDF_SANDBOX ?? prod,
    allowedOrigins: [...new Set([c.LIBRO_WEB_ORIGIN, ...c.LIBRO_EXTRA_WEB_ORIGINS])],
    basePrefixes,
    publicAppUrl: publicAppUrl(c),
  };
}

const DEV = '운영에서 개발용 값을 쓸 수 없습니다';
const HTTPS = '운영에서는 HTTPS만 쓸 수 있습니다';

/** 운영 기동 거부 검사 (AUTH-01, ADM-05). [변수, 이유] */
export function productionIssues(c: Parsed): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const add = (bad: boolean, key: string, why = DEV) => bad && out.push([key, why]);
  const changeMe = (v: string | undefined) => !!v && /change-me/i.test(v);
  add(c.LIBRO_DEV_LOGIN, 'LIBRO_DEV_LOGIN', '운영에서 더미 계정 로그인을 켤 수 없습니다 (AUTH-01)');
  add(
    c.LIBRO_JWT_SECRET === DEV_VALUES.jwtSecret || changeMe(c.LIBRO_JWT_SECRET),
    'LIBRO_JWT_SECRET',
  );
  add(
    c.LIBRO_INTERNAL_TOKEN === DEV_VALUES.internalToken || changeMe(c.LIBRO_INTERNAL_TOKEN),
    'LIBRO_INTERNAL_TOKEN',
  );
  add(
    c.LIBRO_INTERNAL_TOKEN === c.LIBRO_JWT_SECRET,
    'LIBRO_INTERNAL_TOKEN',
    'JWT 키와 같은 값을 쓸 수 없습니다',
  );
  add(
    !!c.LIBRO_METRICS_TOKEN &&
      (changeMe(c.LIBRO_METRICS_TOKEN) ||
        c.LIBRO_METRICS_TOKEN === c.LIBRO_JWT_SECRET ||
        c.LIBRO_METRICS_TOKEN === c.LIBRO_INTERNAL_TOKEN),
    'LIBRO_METRICS_TOKEN',
    '개발값이거나 다른 비밀과 같은 값을 쓸 수 없습니다',
  );
  add(c.LIBRO_S3_ACCESS_KEY === DEV_VALUES.s3AccessKey, 'LIBRO_S3_ACCESS_KEY');
  add(c.LIBRO_S3_SECRET_KEY === DEV_VALUES.s3SecretKey, 'LIBRO_S3_SECRET_KEY');
  add(c.LIBRO_S3_BUCKET === DEV_VALUES.s3Bucket, 'LIBRO_S3_BUCKET');
  add(c.LIBRO_MAIL_DRIVER === 'memory', 'LIBRO_MAIL_DRIVER');
  add(c.LIBRO_MAIL_DRIVER === 'smtp' && c.LIBRO_SMTP_URL === DEV_VALUES.smtpUrl, 'LIBRO_SMTP_URL');
  add(/\.test\b/i.test(c.LIBRO_MAIL_FROM), 'LIBRO_MAIL_FROM');
  add(
    c.LIBRO_MAIL_ALLOWED_DOMAINS.length === 0,
    'LIBRO_MAIL_ALLOWED_DOMAINS',
    '운영에서는 허용 도메인을 지정해야 합니다',
  );
  add(
    c.LIBRO_MAIL_ALLOWED_DOMAINS.some((d) => d.endsWith('.test')),
    'LIBRO_MAIL_ALLOWED_DOMAINS',
  );
  add(urlPassword(c.LIBRO_DATABASE_URL) === DEV_VALUES.dbPassword, 'LIBRO_DATABASE_URL');
  add(c.LIBRO_AUTH_OIDC_CLIENT_SECRET === DEV_VALUES.oidcSecret, 'LIBRO_AUTH_OIDC_CLIENT_SECRET');
  add(
    c.LIBRO_AUTH_OIDC_PROVIDER === 'mock-oidc' && !!c.LIBRO_AUTH_OIDC_ISSUER,
    'LIBRO_AUTH_OIDC_PROVIDER',
    '운영에서 mock-oidc는 쓸 수 없습니다',
  );
  add(
    c.LIBRO_AUTH_OIDC_PROVIDER === 'entra' &&
      !!c.LIBRO_AUTH_OIDC_ISSUER &&
      !c.LIBRO_AUTH_OIDC_TENANT_ID,
    'LIBRO_AUTH_OIDC_TENANT_ID',
    'Entra를 쓰려면 테넌트 ID가 필요합니다',
  );
  add(!c.LIBRO_WEB_ORIGIN.startsWith('https://'), 'LIBRO_WEB_ORIGIN', HTTPS);
  add(
    !c.LIBRO_PUBLIC_APP_URL,
    'LIBRO_PUBLIC_APP_URL',
    '운영에서는 메일·내보내기 링크에 쓸 앱 주소(전체 URL)를 지정해야 합니다',
  );
  add(
    !!c.LIBRO_PUBLIC_APP_URL && !c.LIBRO_PUBLIC_APP_URL.startsWith('https://'),
    'LIBRO_PUBLIC_APP_URL',
    HTTPS,
  );
  add(c.LIBRO_COOKIE_SECURE === false, 'LIBRO_COOKIE_SECURE', HTTPS);
  add(
    c.LIBRO_EXTRA_WEB_ORIGINS.length > 0,
    'LIBRO_EXTRA_WEB_ORIGINS',
    '운영에서는 쓸 수 없습니다 (개발 프록시 전용)',
  );
  add(
    !(c.LIBRO_S3_PUBLIC_ENDPOINT ?? c.LIBRO_S3_ENDPOINT).startsWith('https://'),
    'LIBRO_S3_PUBLIC_ENDPOINT',
    '브라우저가 쓰는 스토리지 주소는 https여야 합니다',
  );
  return out;
}

/** 기동은 하지만 운영에서 확인해야 할 설정 (main이 warn 로그로 남긴다, 08 T6) */
export function configWarnings(c: Config): string[] {
  if (c.NODE_ENV !== 'production') return [];
  const w: string[] = [];
  if (c.LIBRO_TRUST_PROXY === false)
    w.push(
      'LIBRO_TRUST_PROXY 미설정: 리버스 프록시 뒤라면 IP Rate limit·감사 로그 IP가 프록시 IP 하나로 묶입니다 (08 T6)',
    );
  return w;
}

function urlPassword(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).password) || undefined;
  } catch {
    return undefined;
  }
}
