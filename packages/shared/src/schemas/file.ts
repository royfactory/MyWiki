import { z } from 'zod';
import { IsoDateTime } from './common.js';

// FILE-01~03 파일 계약. 업로드: POST /files/uploads → 서명 URL로 PUT → POST /files/:id/complete
// 다운로드: GET /files/:id/url → 5분 서명 URL (첨부가 속한 페이지 page.read 확인)

/** FILE-01 이미지 형식 (SVG는 래스터 변환 후 표시) */
export const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
] as const;
export const isImageMime = (m: string) => (IMAGE_MIME_TYPES as readonly string[]).includes(m);
/** FILE-03 서명 URL 수명 */
export const FILE_URL_TTL_SEC = 300;
/** FILE-02 썸네일 폭 */
export const THUMB_WIDTHS = [400, 1200] as const;

const Mime = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/,
    'MIME 형식이 아닙니다',
  );
const FileName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (n) => ![...n].some((ch) => ch.charCodeAt(0) < 0x20 || ch === '/' || ch === '\\'),
    '파일 이름에 쓸 수 없는 문자가 있습니다',
  );

export const FileStatus = z.enum(['pending', 'ready', 'rejected']);

export const FileDto = z.object({
  id: z.uuid(),
  pageId: z.uuid().nullable(),
  name: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  /** pending = 업로드 대기 또는 검사·썸네일 처리 중 */
  status: FileStatus,
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** 썸네일 폭 목록 (처리 끝난 이미지만) */
  thumbnails: z.array(z.number().int()),
  createdAt: IsoDateTime,
});
export type FileDto = z.infer<typeof FileDto>;

/**
 * POST /files/uploads (page.edit on pageId). 크기 상한은 워크스페이스 maxFileMb(413 FILE_TOO_LARGE).
 * 응답의 upload.headers를 그대로 붙여 PUT한다 (Content-Type·Content-Length가 서명에 들어간다)
 */
export const CreateUploadBody = z.object({
  pageId: z.uuid(),
  name: FileName,
  size: z.number().int().positive(),
  mime: Mime,
});
export type CreateUploadBody = z.infer<typeof CreateUploadBody>;

export const CreateUploadResponse = z.object({
  file: FileDto,
  upload: z.object({
    method: z.literal('PUT'),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: IsoDateTime,
  }),
});
export type CreateUploadResponse = z.infer<typeof CreateUploadResponse>;

/** POST /files/:id/complete → FileDto (스토리지 크기 확인, 409 FILE_UPLOAD_INCOMPLETE). 검사·썸네일은 worker */
export const CompleteUploadResponse = FileDto;

/**
 * GET /files/:id/url?variant=&disposition= (Bearer, 첨부가 속한 페이지 또는 처음 올린 페이지를 볼 수 있어야 한다)
 * → { url, expiresAt }. url은 `{base}api/v1/files/:id/raw?…&exp=&sig=` 서명 경로(HMAC, 5분)라
 * 쿠키·헤더 없이 `<img src>`·다운로드 링크에 바로 쓴다. raw 경로가 S3 서명 URL로 302 한다.
 * 이미지 미리보기 외(그리고 SVG)는 attachment (FILE-03)
 */
export const FileVariant = z.enum(['original', 'thumb400', 'thumb1200']);
export type FileVariant = z.infer<typeof FileVariant>;
export const FileUrlQuery = z.object({
  variant: FileVariant.default('original'),
  disposition: z.enum(['inline', 'attachment']).optional(),
});
export type FileUrlQuery = z.input<typeof FileUrlQuery>;

export const FileUrlResponse = z.object({ url: z.string(), expiresAt: IsoDateTime });
export type FileUrlResponse = z.infer<typeof FileUrlResponse>;

/** GET /files/:id/raw (public, 서명 검증) 쿼리. 서버가 만든 값을 그대로 쓴다 */
export const FileRawQuery = z.object({
  variant: FileVariant.default('original'),
  disposition: z.enum(['inline', 'attachment']).default('attachment'),
  exp: z.coerce.number().int().positive(),
  sig: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/),
});
export type FileRawQuery = z.infer<typeof FileRawQuery>;
