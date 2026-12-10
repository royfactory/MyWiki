import type { DbOrTx } from '@libro/db';
import {
  ExportOptions,
  IoErrorCode,
  type ExportJobDto,
  type ExportKind,
  type ImportJobDto,
  type ImportKind,
  type ImportReport,
  type ImportTarget,
  type IoJobStatus,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull } from '../../common/db/time.js';

// IO-06 import_jobs · export_jobs (05 §3.13). 리포지토리 함수 첫 인자는 workspaceId

export interface ImportJobRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  user_id: string;
  kind: ImportKind;
  file_id: string | null;
  target: ImportTarget;
  status: IoJobStatus;
  progress: number;
  report: ImportReport | null;
  created_page_ids: string[];
  error: string | null;
  error_code: string | null;
  source_key: string | null;
  source_name: string | null;
  source_size: string | null;
  source_expires_at: Date | string | null;
  attempts: number;
  created_at: Date | string;
  finished_at: Date | string | null;
}

export interface ExportJobRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  user_id: string;
  kind: ExportKind;
  page_id: string | null;
  options: Record<string, unknown>;
  status: IoJobStatus;
  progress: number;
  result_key: string | null;
  result_name: string | null;
  result_size: string | null;
  page_count: number | null;
  expires_at: Date | string | null;
  error: string | null;
  error_code: string | null;
  attempts: number;
  created_at: Date | string;
  finished_at: Date | string | null;
}

const errorOf = (code: string | null, message: string | null) =>
  code
    ? {
        code: IoErrorCode.safeParse(code).success ? (code as IoErrorCode) : ('INTERNAL' as const),
        message: (message ?? '').slice(0, 500),
      }
    : null;

/** 원본이 남아 있는가 (첨부 파일에서 가져왔거나, 올린 원본이 24시간 안) */
export const importSourceAvailable = (r: ImportJobRow, now = Date.now()) =>
  !!r.file_id ||
  (!!r.source_key && !!r.source_expires_at && new Date(r.source_expires_at).getTime() > now);

export function toImportDto(r: ImportJobRow): ImportJobDto {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    progress: r.progress,
    target: r.target,
    sourceName: r.source_name,
    rootPageId: r.status === 'done' ? (r.created_page_ids[0] ?? r.target.pageId ?? null) : null,
    createdPageIds: r.created_page_ids,
    report: r.report,
    error: errorOf(r.error_code, r.error),
    retryable: r.status === 'failed' && importSourceAvailable(r),
    createdAt: iso(r.created_at),
    finishedAt: isoOrNull(r.finished_at),
  };
}

export function toExportDto(r: ExportJobRow): ExportJobDto {
  const live = r.result_key && r.expires_at && new Date(r.expires_at).getTime() > Date.now();
  return {
    id: r.id,
    kind: r.kind,
    pageId: r.page_id,
    status: r.status,
    progress: r.progress,
    options: ExportOptions.parse(r.options ?? {}),
    fileName: r.result_name,
    size: r.result_size === null ? null : Number(r.result_size),
    pageCount: r.page_count,
    expiresAt: live ? isoOrNull(r.expires_at) : null,
    error: errorOf(r.error_code, r.error),
    retryable: r.status === 'failed' && !!r.page_id,
    createdAt: iso(r.created_at),
    finishedAt: isoOrNull(r.finished_at),
  };
}

export async function getImportJob(db: DbOrTx, ws: string, id: string) {
  const { rows } = await db.execute<ImportJobRow>(
    sql`SELECT * FROM import_jobs WHERE workspace_id = ${ws} AND id = ${id}`,
  );
  return rows[0] ?? null;
}

export async function getExportJob(db: DbOrTx, ws: string, id: string) {
  const { rows } = await db.execute<ExportJobRow>(
    sql`SELECT * FROM export_jobs WHERE workspace_id = ${ws} AND id = ${id}`,
  );
  return rows[0] ?? null;
}

/** IO-06 사용자당 대기·실행 중 작업 수 (가져오기 + 내보내기) */
export async function activeJobCount(db: DbOrTx, ws: string, userId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT (SELECT count(*) FROM import_jobs WHERE workspace_id = ${ws} AND user_id = ${userId} AND status IN ('queued', 'running'))::int
         + (SELECT count(*) FROM export_jobs WHERE workspace_id = ${ws} AND user_id = ${userId} AND status IN ('queued', 'running'))::int AS n`);
  return rows[0]?.n ?? 0;
}

/** 같은 사용자의 작업 생성을 한 줄로 세운다 (동시 3개 검사 경합 방지) */
export async function lockUserJobs(tx: DbOrTx, ws: string, userId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`io-jobs:${ws}:${userId}`}))`);
}
