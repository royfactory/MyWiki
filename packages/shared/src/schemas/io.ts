import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { PROVISIONAL } from '../defaults/provisional.js';

// IO-01~06 가져오기·내보내기 계약 (04 §8.9). CSV 가져오기·내보내기는 DB-08(database.ts)에 따로 있다.
// 흐름: POST /imports/uploads → 서명 URL로 PUT → POST /imports {uploadId, target} → job.progress·job.completed
//      POST /exports → job.progress·job.completed → GET /exports/:id/download

/** IO 상한 (08 D-IO01). 바꾸면 08도 고친다 */
/** D-IO01 사람이 정할 상한은 PROVISIONAL.io (08), 나머지는 구현 값 */
export const IO_LIMITS = {
  /** IO-01 .md 하나 / .zip 업로드 */
  markdownMaxBytes: PROVISIONAL.io.markdownMaxBytes,
  /** IO-02 .docx 하나 최대 50MB */
  docxMaxBytes: PROVISIONAL.io.docxMaxBytes,
  /** IO-03 Confluence HTML 내보내기 zip */
  confluenceMaxBytes: PROVISIONAL.io.confluenceMaxBytes,
  /** zip 안 항목 수 (폴더 포함) */
  zipMaxEntries: PROVISIONAL.io.zipMaxEntries,
  /** zip을 풀었을 때 전체 크기 (zip bomb 방지) */
  zipMaxUncompressedBytes: PROVISIONAL.io.zipMaxUncompressedBytes,
  /** 가져오기 한 번에 만드는 페이지 수 */
  importPagesMax: PROVISIONAL.io.importPagesMax,
  /** 가져오는 이미지·첨부 하나 */
  importFileMaxBytes: PROVISIONAL.io.importFileMaxBytes,
  /** IO-06 사용자당 동시(대기 + 실행) 가져오기·내보내기 */
  concurrentJobsPerUser: PROVISIONAL.io.concurrentJobsPerUser,
  /** IO-06 결과 파일·올린 원본 보관 (시간) */
  resultTtlHours: PROVISIONAL.io.resultTtlHours,
  /** 업로드 서명 URL 수명 (초) */
  uploadTtlSec: 15 * 60,
  /** 내보내기 한 번에 담는 페이지 수 (하위 포함) */
  exportPagesMax: PROVISIONAL.io.exportPagesMax,
  /** PDF 하위 포함 최대 페이지 수 */
  pdfPagesMax: PROVISIONAL.io.pdfPagesMax,
  /** PDF 렌더 동시 개수 (worker 프로세스당) · 한 건 제한 시간 */
  pdfConcurrency: 2,
  pdfTimeoutMs: 120_000,
  /** M5 보안 M-1 가져오기 변환(파일 하나) 제한 시간 · 가져오기 작업 전체 제한 시간 */
  convertTimeoutMs: 60_000,
  importTimeoutMs: 30 * 60_000,
  /** 시작 요청 Rate limit (사용자당 시간당) */
  requestsPerHour: PROVISIONAL.io.requestsPerHour,
} as const;

export const ImportKind = z.enum(['markdown', 'docx', 'confluence']);
export type ImportKind = z.infer<typeof ImportKind>;
export const ExportKind = z.enum(['markdown', 'pdf']);
export type ExportKind = z.infer<typeof ExportKind>;
export const IoJobStatus = z.enum(['queued', 'running', 'done', 'failed', 'canceled']);
export type IoJobStatus = z.infer<typeof IoJobStatus>;

/** 형식별 업로드 상한 */
export const importMaxBytes = (kind: ImportKind): number =>
  kind === 'docx'
    ? IO_LIMITS.docxMaxBytes
    : kind === 'confluence'
      ? IO_LIMITS.confluenceMaxBytes
      : IO_LIMITS.markdownMaxBytes;

const FileName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (n) => ![...n].some((ch) => ch.charCodeAt(0) < 0x20 || ch === '/' || ch === '\\'),
    '파일 이름에 쓸 수 없는 문자가 있습니다',
  );

/**
 * POST /imports/uploads (member) — 원본 파일 올리기 준비. 확장자: markdown .md/.markdown/.zip, docx .docx, confluence .zip.
 * 크기 상한을 넘으면 413 FILE_TOO_LARGE(details.maxBytes). 응답의 upload.headers를 그대로 붙여 PUT한다.
 * uploadId는 올린 사람만 쓸 수 있고 24시간 보관된다(실패 후 다시 시도용)
 */
export const CreateImportUploadBody = z.object({
  kind: ImportKind,
  name: FileName,
  size: z.number().int().positive(),
});
export type CreateImportUploadBody = z.infer<typeof CreateImportUploadBody>;

export const CreateImportUploadResponse = z.object({
  uploadId: z.uuid(),
  upload: z.object({
    method: z.literal('PUT'),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: IsoDateTime,
  }),
});
export type CreateImportUploadResponse = z.infer<typeof CreateImportUploadResponse>;

/**
 * 가져올 위치 (정확히 하나). 모두 대상 위치 `편집` 이상(IO-01).
 * - parentId: 이 페이지 아래 하위 페이지로 / teamspaceId: 팀스페이스 맨 위 / private: 개인 공간
 * - pageId + mode: 기존 페이지 본문에 넣는다(.md 하나·.docx만, zip은 이 페이지 아래 하위로).
 *   append = 끝에 덧붙임, replace = 본문 교체. 넣기 전에 `before_import` 버전을 남긴다
 */
export const ImportTarget = z
  .object({
    parentId: z.uuid().optional(),
    teamspaceId: z.uuid().optional(),
    private: z.literal(true).optional(),
    pageId: z.uuid().optional(),
    mode: z.enum(['append', 'replace']).optional(),
  })
  .refine(
    (t) =>
      [t.parentId, t.teamspaceId, t.private, t.pageId].filter((x) => x !== undefined).length === 1,
    'parentId, teamspaceId, private, pageId 중 하나만 지정합니다',
  )
  .refine((t) => (t.mode === undefined) === (t.pageId === undefined), 'mode는 pageId와 함께만');
export type ImportTarget = z.infer<typeof ImportTarget>;

/**
 * POST /imports (member, 서비스가 위치 권한 확인) — uploadId(POST /imports/uploads) 또는 fileId(볼 수 있는 기존 첨부) 중 하나.
 * 202 ImportJobDto. 동시 작업 3개 초과 429 JOB_LIMIT
 */
export const CreateImportBody = z
  .object({
    kind: ImportKind,
    uploadId: z.uuid().optional(),
    fileId: z.uuid().optional(),
    target: ImportTarget,
  })
  .refine((b) => (b.uploadId === undefined) !== (b.fileId === undefined), 'uploadId 또는 fileId');
export type CreateImportBody = z.infer<typeof CreateImportBody>;

/** 작업 실패 원인 (웹이 code로 i18n 문구를 고른다) */
export const IoErrorCode = z.enum([
  /** 원본이 상한(크기·zip 풀린 크기)을 넘음 */
  'IO_TOO_LARGE',
  /** zip 안에 바깥 경로(../, 절대 경로)를 가리키는 항목 (zip slip) */
  'IO_ZIP_UNSAFE',
  /** zip 항목·페이지 수 상한 초과 */
  'IO_TOO_MANY_FILES',
  /** 형식이 맞지 않음(깨진 zip·docx, index.html 없음 등) */
  'IO_INVALID_FILE',
  /** 가져올 문서가 없음 */
  'IO_NOTHING_TO_IMPORT',
  /** 대상 위치가 사라졌거나 권한을 잃음 (실행할 때 다시 확인) */
  'IO_TARGET_UNAVAILABLE',
  /** 원본(24시간)·결과가 만료됨 → 다시 올린다 */
  'IO_SOURCE_EXPIRED',
  /** 내보낼 페이지를 볼 수 없게 됨 */
  'IO_PAGE_UNAVAILABLE',
  /** PDF 렌더 시간 초과 */
  'IO_TIMEOUT',
  'INTERNAL',
]);
export type IoErrorCode = z.infer<typeof IoErrorCode>;
export const IoError = z.object({ code: IoErrorCode, message: z.string().max(500) });
export type IoError = z.infer<typeof IoError>;

/** 가져오기 중 변환하지 못했거나 알려야 할 것 (IO-02·03 "목록으로 알려 준다") */
export const ImportWarningCode = z.enum([
  /** docx 도형·텍스트 상자·차트 */
  'docx_shape',
  /** docx 머리글·바닥글 */
  'docx_header_footer',
  /** docx 각주·미주 (본문 끝 목록으로 남김) */
  'docx_footnote',
  /** docx 그 밖의 mammoth 경고 (지원하지 않는 스타일 등) */
  'docx_other',
  /** Confluence 매크로 중 변환하지 않고 텍스트로 남긴 것 (detail = 매크로 이름) */
  'confluence_macro',
  /** Confluence 권한은 가져오지 않음 — 대상 위치의 상속을 따른다 (항상 1건) */
  'confluence_permissions',
  /** 바깥 주소 이미지 (내려받지 않고 링크로 남김) */
  'external_image',
  /** 가리키는 파일·페이지가 원본 안에 없음 (텍스트로 남김) */
  'missing_target',
  /** 이미지·첨부가 상한을 넘어 빠짐 */
  'file_too_large',
  /** 스키마에 없는 서식·요소를 버림 (텍스트는 남김) */
  'unsupported_content',
  /** 페이지 수 상한으로 일부만 가져옴 */
  'pages_truncated',
]);
export type ImportWarningCode = z.infer<typeof ImportWarningCode>;

export const ImportReport = z.object({
  /** 만든 페이지 수 (기존 페이지에 넣었으면 0) */
  pageCount: z.number().int().nonnegative(),
  /** 올린 이미지·첨부 수 */
  fileCount: z.number().int().nonnegative(),
  warnings: z.array(
    z.object({
      code: ImportWarningCode,
      count: z.number().int().positive(),
      /** 예: 매크로 이름, 파일 경로 (최대 20개, 각 200자) */
      details: z.array(z.string().max(200)).max(20),
    }),
  ),
});
export type ImportReport = z.infer<typeof ImportReport>;

export const ImportJobDto = z.object({
  id: z.uuid(),
  kind: ImportKind,
  status: IoJobStatus,
  /** 0~100 */
  progress: z.number().int().min(0).max(100),
  target: ImportTarget,
  /** 올린 파일 이름 */
  sourceName: z.string().nullable(),
  /** 가져온 맨 위 페이지 (기존 페이지에 넣었으면 그 페이지). 끝나기 전·실패는 null */
  rootPageId: z.uuid().nullable(),
  createdPageIds: z.array(z.uuid()),
  report: ImportReport.nullable(),
  error: IoError.nullable(),
  /** 실패했고 원본이 남아 있으면 POST /imports/:id/retry 가능 */
  retryable: z.boolean(),
  createdAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
});
export type ImportJobDto = z.infer<typeof ImportJobDto>;

export const PdfPaper = z.enum(['A4', 'Letter']);
export const PdfOrientation = z.enum(['portrait', 'landscape']);

/** 내보내기 선택 (IO-04·05). includeAttachments는 Markdown만, paper·orientation·scale은 PDF만 쓴다 */
export const ExportOptions = z.object({
  includeChildren: z.boolean().default(false),
  includeAttachments: z.boolean().default(false),
  paper: PdfPaper.default('A4'),
  orientation: PdfOrientation.default('portrait'),
  /** 배율 0.5~2 (Chromium page.pdf scale) */
  scale: z.number().min(0.5).max(2).default(1),
});
export type ExportOptions = z.infer<typeof ExportOptions>;
export type ExportOptionsInput = z.input<typeof ExportOptions>;

/** POST /exports (page.export on pageId = 보기 이상) → 202 ExportJobDto. 동시 작업 3개 초과 429 JOB_LIMIT */
export const CreateExportBody = z.object({
  kind: ExportKind,
  pageId: z.uuid(),
  options: ExportOptions.default({
    includeChildren: false,
    includeAttachments: false,
    paper: 'A4',
    orientation: 'portrait',
    scale: 1,
  }),
});
export type CreateExportBody = z.infer<typeof CreateExportBody>;
export type CreateExportInput = z.input<typeof CreateExportBody>;

export const ExportJobDto = z.object({
  id: z.uuid(),
  kind: ExportKind,
  /** 내보낸 페이지 (지워졌으면 null) */
  pageId: z.uuid().nullable(),
  status: IoJobStatus,
  progress: z.number().int().min(0).max(100),
  options: ExportOptions,
  /** 결과 파일 이름 (.md · .zip · .pdf) */
  fileName: z.string().nullable(),
  /** 결과 크기 (바이트) */
  size: z.number().int().nonnegative().nullable(),
  /** 담긴 페이지 수 (볼 수 없는 하위는 빠진다) */
  pageCount: z.number().int().nonnegative().nullable(),
  /** 결과 보관 만료 (완료 + 24시간). 지나면 download 404 */
  expiresAt: IsoDateTime.nullable(),
  error: IoError.nullable(),
  retryable: z.boolean(),
  createdAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
});
export type ExportJobDto = z.infer<typeof ExportJobDto>;

/** GET /exports/:id/download (만든 사람만) → 서명 URL (결과 만료 시각까지, 최대 24시간) */
export const ExportDownloadResponse = z.object({ url: z.string(), expiresAt: IsoDateTime });
export type ExportDownloadResponse = z.infer<typeof ExportDownloadResponse>;

/** GET /imports · GET /exports (내 작업, 최근 순) */
export const IoJobListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const ImportJobListResponse = z.object({ items: z.array(ImportJobDto) });
export type ImportJobListResponse = z.infer<typeof ImportJobListResponse>;
export const ExportJobListResponse = z.object({ items: z.array(ExportJobDto) });
export type ExportJobListResponse = z.infer<typeof ExportJobListResponse>;

/**
 * 이벤트 job.progress / job.completed (본인에게만, 04 §10.3)의 IO 작업 data. jobId = import/export 작업 ID.
 * kind: 'io.import' | 'io.export'. completed의 job = 최신 DTO (실패면 status failed + error)
 */
export const IoJobProgressEventData = z.object({
  jobId: z.uuid(),
  kind: z.enum(['io.import', 'io.export']),
  progress: z.number().int().min(0).max(100),
  status: IoJobStatus,
});
export type IoJobProgressEventData = z.infer<typeof IoJobProgressEventData>;
export const IoJobCompletedEventData = z.union([
  z.object({ jobId: z.uuid(), kind: z.literal('io.import'), job: ImportJobDto }),
  z.object({ jobId: z.uuid(), kind: z.literal('io.export'), job: ExportJobDto }),
]);
export type IoJobCompletedEventData = z.infer<typeof IoJobCompletedEventData>;
