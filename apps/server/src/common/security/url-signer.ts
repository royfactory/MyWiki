import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Config } from '../../config.js';
import { currentRequestContext } from '../infra/request-context.js';

/**
 * 짧은 서명 URL (04 §8.8, FILE-03, AUTH-04): `<img src>`처럼 헤더를 붙일 수 없는 곳에 쓴다.
 * 서명 = HMAC-SHA256(파생 키, 구성 요소 | exp). 경로에 base path를 넣는다(요청이 붙여 온 접두사 우선)
 */
export class UrlSigner {
  private readonly key: Buffer;
  constructor(
    private readonly config: Pick<
      Config,
      'LIBRO_JWT_SECRET' | 'LIBRO_BASE_PATH' | 'LIBRO_S3_ENDPOINT' | 'LIBRO_S3_PUBLIC_ENDPOINT'
    >,
  ) {
    this.key = createHmac('sha256', config.LIBRO_JWT_SECRET).update('libro:signed-url:v1').digest();
  }

  sign(parts: readonly string[], exp: number): string {
    return createHmac('sha256', this.key)
      .update(`${parts.join('|')}|${exp}`)
      .digest('base64url')
      .slice(0, 43);
  }

  verify(parts: readonly string[], exp: number, sig: string, now = Date.now()): boolean {
    if (!Number.isFinite(exp) || exp * 1000 < now) return false;
    const want = Buffer.from(this.sign(parts, exp));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /** `{base}api/v1` (요청 문맥의 접두사 → LIBRO_BASE_PATH) */
  /**
   * QA B4: 브라우저가 열 스토리지 서명 URL. LIBRO_S3_PUBLIC_ENDPOINT가 있으면 그대로(그 주소로 서명됨),
   * 없고 요청이 base path로 왔으면 같은 origin의 `{base}s3/<bucket>/<key>?<서명>`(프록시가 서명 검증 후 내부 스토리지로 중계)
   */
  storageUrl(url: string): string {
    if (this.config.LIBRO_S3_PUBLIC_ENDPOINT) return url;
    const prefix = currentRequestContext()?.basePrefix;
    if (!prefix) return url;
    const internal = new URL(this.config.LIBRO_S3_ENDPOINT);
    const u = new URL(url);
    if (u.origin !== internal.origin) return url;
    const root = internal.pathname.replace(/\/$/, '');
    return `${prefix.endsWith('/') ? prefix : `${prefix}/`}s3${u.pathname.slice(root.length)}${u.search}`;
  }

  apiBase(): string {
    const prefix = currentRequestContext()?.basePrefix ?? this.config.LIBRO_BASE_PATH;
    return `${prefix}api/v1`;
  }
}
