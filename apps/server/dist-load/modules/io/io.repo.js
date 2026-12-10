import { ExportOptions, IoErrorCode, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull } from '../../common/db/time.js';
const errorOf = (code, message) => code
    ? {
        code: IoErrorCode.safeParse(code).success ? code : 'INTERNAL',
        message: (message ?? '').slice(0, 500),
    }
    : null;
/** 원본이 남아 있는가 (첨부 파일에서 가져왔거나, 올린 원본이 24시간 안) */
export const importSourceAvailable = (r, now = Date.now()) => !!r.file_id ||
    (!!r.source_key && !!r.source_expires_at && new Date(r.source_expires_at).getTime() > now);
export function toImportDto(r) {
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
export function toExportDto(r) {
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
export async function getImportJob(db, ws, id) {
    const { rows } = await db.execute(sql `SELECT * FROM import_jobs WHERE workspace_id = ${ws} AND id = ${id}`);
    return rows[0] ?? null;
}
export async function getExportJob(db, ws, id) {
    const { rows } = await db.execute(sql `SELECT * FROM export_jobs WHERE workspace_id = ${ws} AND id = ${id}`);
    return rows[0] ?? null;
}
/** IO-06 사용자당 대기·실행 중 작업 수 (가져오기 + 내보내기) */
export async function activeJobCount(db, ws, userId) {
    const { rows } = await db.execute(sql `
    SELECT (SELECT count(*) FROM import_jobs WHERE workspace_id = ${ws} AND user_id = ${userId} AND status IN ('queued', 'running'))::int
         + (SELECT count(*) FROM export_jobs WHERE workspace_id = ${ws} AND user_id = ${userId} AND status IN ('queued', 'running'))::int AS n`);
    return rows[0]?.n ?? 0;
}
/** 같은 사용자의 작업 생성을 한 줄로 세운다 (동시 3개 검사 경합 방지) */
export async function lockUserJobs(tx, ws, userId) {
    await tx.execute(sql `SELECT pg_advisory_xact_lock(hashtext(${`io-jobs:${ws}:${userId}`}))`);
}
//# sourceMappingURL=io.repo.js.map