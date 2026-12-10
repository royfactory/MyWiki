import { createS3StorageProvider } from './s3.js';

// StorageProvider (02 §5, 04 §8.8). 개발 SeaweedFS(S3 호환, 8433), 운영 S3/사내 스토리지(08 T4).
// 인터페이스에는 AWS SDK 타입을 드러내지 않는다.

export interface UploadUrl {
  url: string;
  /** 업로드할 때 그대로 붙여야 하는 헤더 (서명에 들어간다) */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface DownloadUrlOptions {
  ttlSec: number;
  filename?: string;
  inline?: boolean;
  contentType?: string;
}

export interface StorageProvider {
  readonly driver: StorageDriver;
  /** Presigned PUT. Content-Type·Content-Length가 서명에 들어간다 */
  presignPut(key: string, mime: string, size: number, ttlSec: number): Promise<UploadUrl>;
  /** Presigned GET (FILE-03 5분) */
  presignGet(key: string, opts: DownloadUrlOptions): Promise<string>;
  head(key: string): Promise<{ size: number; contentType: string | undefined } | null>;
  put(key: string, body: Uint8Array, mime: string): Promise<void>;
  get(key: string, opts?: { maxBytes?: number }): Promise<Buffer>;
  /** [start, end] (end 포함) 바이트. 형식 감지용 앞부분 읽기 */
  getRange(key: string, start: number, end: number): Promise<Buffer>;
  /** 없는 키는 무시한다 */
  delete(keys: string[]): Promise<void>;
  /** 개발·테스트: 버킷이 없으면 만들고 브라우저 직접 업로드용 CORS를 건다 */
  ensureBucket(corsOrigins: string[]): Promise<void>;
}

export type StorageDriver = 's3';

export interface StorageEnv {
  driver: StorageDriver;
  endpoint: string;
  /** 브라우저가 접속하는 주소 (서명 URL 호스트). 없으면 endpoint */
  publicEndpoint?: string | undefined;
  region?: string | undefined;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle?: boolean | undefined;
}

export function createStorageProvider(env: StorageEnv): StorageProvider {
  switch (env.driver) {
    case 's3':
      return createS3StorageProvider(env);
  }
}

/** Content-Disposition 파일명 (RFC 6266/5987). 따옴표·줄바꿈·경로 문자를 없앤다 */
export function contentDisposition(kind: 'inline' | 'attachment', filename?: string): string {
  if (!filename) return kind;
  const safe = filename.replace(/[\r\n"\\/]/g, '_');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}
