import {
  createConvertProvider,
  createDevPasswordAuthProvider,
  createMailProvider,
  createOidcAuthProvider,
  createPostgresSearchProvider,
  createSeedDirectoryProvider,
  createStorageProvider,
  type SqlQueryable,
} from '@libro/providers';
import { IO_LIMITS } from '@libro/shared';
import type { Config } from '../../config.js';

// Provider 선택은 환경변수로 (02 §5). 비즈니스 로직은 인터페이스만 쓴다.

export const createStorage = (c: Config) =>
  createStorageProvider({
    driver: c.LIBRO_STORAGE_DRIVER,
    endpoint: c.LIBRO_S3_ENDPOINT,
    publicEndpoint: c.LIBRO_S3_PUBLIC_ENDPOINT,
    region: c.LIBRO_S3_REGION,
    bucket: c.LIBRO_S3_BUCKET,
    accessKey: c.LIBRO_S3_ACCESS_KEY,
    secretKey: c.LIBRO_S3_SECRET_KEY,
  });

export const createMail = (c: Config) =>
  createMailProvider({
    driver: c.LIBRO_MAIL_DRIVER,
    smtpUrl: c.LIBRO_SMTP_URL,
    from: c.LIBRO_MAIL_FROM,
    allowedDomains: c.LIBRO_MAIL_ALLOWED_DOMAINS,
  });

export const createSearch = (c: Config, db: SqlQueryable) => {
  switch (c.LIBRO_SEARCH_DRIVER) {
    case 'postgres':
      return createPostgresSearchProvider(db);
  }
};

export const createDirectory = (db: SqlQueryable) => createSeedDirectoryProvider(db);
export const createPasswordAuth = (db: SqlQueryable) => createDevPasswordAuthProvider(db);

/** OIDC (AUTH-02). 설정이 없으면 null (Entra 연결 전) */
export const createOidc = (c: Config) =>
  c.LIBRO_AUTH_OIDC_ISSUER && c.LIBRO_AUTH_OIDC_CLIENT_ID && c.LIBRO_AUTH_OIDC_CLIENT_SECRET
    ? createOidcAuthProvider({
        issuer: c.LIBRO_AUTH_OIDC_ISSUER,
        clientId: c.LIBRO_AUTH_OIDC_CLIENT_ID,
        clientSecret: c.LIBRO_AUTH_OIDC_CLIENT_SECRET,
        providerName: c.LIBRO_AUTH_OIDC_PROVIDER,
        tenantId: c.LIBRO_AUTH_OIDC_TENANT_ID,
      })
    : null;

/** IO-02·05 docx 변환·PDF 렌더 (worker). 동시 PDF 2개·제한 시간은 IO_LIMITS */
export const createConvert = (c?: Pick<Config, 'LIBRO_PDF_SANDBOX'>) =>
  createConvertProvider({
    driver: 'local',
    chromiumSandbox: c?.LIBRO_PDF_SANDBOX ?? false,
    pdfConcurrency: IO_LIMITS.pdfConcurrency,
    pdfTimeoutMs: IO_LIMITS.pdfTimeoutMs,
  });
