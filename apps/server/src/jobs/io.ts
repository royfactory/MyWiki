import { viewableFileIds } from '../modules/files/file-access.js';
import type { Database } from '@libro/db';
import type { ConvertProvider, StorageProvider } from '@libro/providers';
import { IO_LIMITS, type NotificationData, type WorkspaceRole } from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import type { Actor } from '../common/auth/context.js';
import type { Logger } from '../common/infra/logger.js';
import type { PermissionService } from '../common/permission/permission.service.js';
import type { CollabCommandClient } from '../collab/command-client.js';
import type { DocumentProcessor } from '../collab/document-processor.js';
import { exportMarkdown, exportPdf } from '../modules/io/export.js';
import { importConfluence } from '../modules/io/import-confluence.js';
import { importDocx } from '../modules/io/import-docx.js';
import { importMarkdownFile, importMarkdownZip } from '../modules/io/import-markdown.js';
import { ImportSession } from '../modules/io/import-session.js';
import { IoFailure } from '../modules/io/io-errors.js';
import {
  getExportJob,
  getImportJob,
  toExportDto,
  toImportDto,
  type ExportJobRow,
  type ImportJobRow,
} from '../modules/io/io.repo.js';
import { IO_UPLOADS_ZSET } from '../modules/io/io.service.js';
import { isZip, readZip } from '../modules/io/zip.js';
import { toNotificationDtos, type NotificationRow } from '../modules/notifications/notify.js';
import type { PagesService } from '../modules/pages/pages.service.js';
import type { UserRefs } from '../modules/users/user-refs.js';
import type { Publisher } from '../realtime/publisher/publisher.js';
import type { JobHandler } from './runner.js';

// IO-01~06 worker: 가져오기(io.import)·내보내기(io.export) 실행, 진행률(job.progress)·완료(job.completed)·알림(job_done),
// 결과·원본 24시간 정리(cron). 실패는 작업에 원인을 남기고 끝낸다(러너 자동 재시도 대신 사용자가 다시 시도)

export interface IoJobDeps {
  db: Database;
  storage: StorageProvider;
  publisher: Publisher;
  perms: PermissionService;
  pages: PagesService;
  users: UserRefs;
  processor: DocumentProcessor;
  collab: CollabCommandClient;
  convert: ConvertProvider;
  logger: Logger;
  /** 앱 주소 (끝 `/`) */
  appUrl: string;
}

const ZIP_LIMITS = {
  maxEntries: IO_LIMITS.zipMaxEntries,
  maxTotalBytes: IO_LIMITS.zipMaxUncompressedBytes,
};

async function actorOf(db: Database, ws: string, userId: string): Promise<Actor | null> {
  const { rows } = await db.execute<{ role: WorkspaceRole }>(sql`
    SELECT m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ${ws} AND m.user_id = ${userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL`);
  return rows[0] ? { userId, sessionId: '', workspaceId: ws, workspaceRole: rows[0].role } : null;
}

/** 진행률: 5% 이상 바뀌었거나 1초 지났을 때만 기록·발행 */
function progressReporter(
  d: IoJobDeps,
  ws: string,
  userId: string,
  table: 'import_jobs' | 'export_jobs',
  id: string,
) {
  let last = 0;
  let at = 0;
  return async (pct: number) => {
    const now = Date.now();
    if (pct - last < 5 && now - at < 1000) return;
    last = pct;
    at = now;
    await d.publisher.run(async (tx, ev) => {
      await tx.execute(
        sql`UPDATE ${sql.raw(table)} SET progress = ${pct} WHERE id = ${id} AND workspace_id = ${ws} AND status = 'running'`,
      );
      ev.emit(
        ws,
        'job.progress',
        { kind: 'users', userIds: [userId] },
        {
          jobId: id,
          kind: table === 'import_jobs' ? 'io.import' : 'io.export',
          progress: pct,
          status: 'running',
        },
      );
    });
  };
}

/** 완료 알림 (NOTI-01 job_done, 본인) + job.completed — 같은 트랜잭션, 커밋 후 발행 */
async function finish(
  d: IoJobDeps,
  ws: string,
  userId: string,
  kind: 'import' | 'export',
  id: string,
  pageId: string | null,
  status: 'done' | 'failed',
  write: (tx: Parameters<Parameters<Publisher['run']>[0]>[0]) => Promise<void>,
) {
  await d.publisher.run(async (tx, ev) => {
    await write(tx);
    const data: NotificationData = { jobId: id, jobKind: kind, jobStatus: status };
    const { rows } = await tx.execute<NotificationRow>(sql`
      INSERT INTO notifications (id, workspace_id, user_id, type, page_id, actor_ids, group_key, data)
      VALUES (${uuidv7()}, ${ws}, ${userId}, 'job_done', ${pageId}, '{}', ${`job_done:${id}`}, ${JSON.stringify(data)}::jsonb)
      RETURNING *`);
    const [dto] = await toNotificationDtos(tx, d.perms, d.users, { userId, workspaceId: ws }, rows);
    ev.emit(
      ws,
      'notification.created',
      { kind: 'users', userIds: [userId] },
      { notification: dto! },
    );
    if (kind === 'import') {
      const row = (await getImportJob(tx, ws, id))!;
      ev.emit(
        ws,
        'job.completed',
        { kind: 'users', userIds: [userId] },
        { jobId: id, kind: 'io.import', job: toImportDto(row) },
      );
    } else {
      const row = (await getExportJob(tx, ws, id))!;
      ev.emit(
        ws,
        'job.completed',
        { kind: 'users', userIds: [userId] },
        { jobId: id, kind: 'io.export', job: toExportDto(row) },
      );
    }
  });
}

const failureOf = (err: unknown) =>
  err instanceof IoFailure
    ? { code: err.code, message: err.message }
    : { code: 'INTERNAL' as const, message: '처리 중 오류가 발생했습니다' };

/** 실행 시작: queued → running (이미 다른 상태면 건너뛴다) */
async function claim(db: Database, table: 'import_jobs' | 'export_jobs', ws: string, id: string) {
  const { rows } = await db.execute(sql`
    UPDATE ${sql.raw(table)} SET status = 'running', progress = 0, attempts = attempts + 1
     WHERE id = ${id} AND workspace_id = ${ws} AND status = 'queued' RETURNING id`);
  return rows.length > 0;
}

export function importHandler(d: IoJobDeps): JobHandler {
  return async (job) => {
    const ws = job.workspaceId!;
    const id = String(job.payload.importJobId);
    if (!(await claim(d.db, 'import_jobs', ws, id))) return;
    const row = (await getImportJob(d.db, ws, id)) as ImportJobRow;
    const report = progressReporter(d, ws, row.user_id, 'import_jobs', id);
    let session: ImportSession | null = null;
    try {
      const actor = await actorOf(d.db, ws, row.user_id);
      if (!actor) throw new IoFailure('IO_TARGET_UNAVAILABLE', '사용자가 비활성입니다');
      session = new ImportSession(d, actor, row.target, report);
      await session.init();
      const data = await loadSource(d, ws, row);
      const name = row.source_name ?? 'import';
      if (row.kind === 'docx') await importDocx(session, d.convert, name, data, ZIP_LIMITS);
      else if (row.kind === 'confluence') {
        if (!isZip(data)) throw new IoFailure('IO_INVALID_FILE', 'zip 파일이 아닙니다');
        await importConfluence(session, await readZip(data, ZIP_LIMITS));
      } else if (isZip(data)) {
        const files = await readZip(data, ZIP_LIMITS);
        await importMarkdownZip(session, files);
      } else await importMarkdownFile(session, name, data);
      const s = session;
      await finish(
        d,
        ws,
        row.user_id,
        'import',
        id,
        s.createdPageIds[0] ?? row.target.pageId ?? null,
        'done',
        async (tx) => {
          await tx.execute(sql`
          UPDATE import_jobs SET status = 'done', progress = 100, finished_at = now(), report = ${JSON.stringify(s.report())}::jsonb,
                 created_page_ids = ${`{${s.createdPageIds.join(',')}}`}::uuid[], error = NULL, error_code = NULL
           WHERE workspace_id = ${ws} AND id = ${id}`);
        },
      );
    } catch (err) {
      const f = failureOf(err);
      if (f.code === 'INTERNAL') d.logger.error({ err, importJobId: id }, 'io.import failed');
      const created = session?.createdPageIds ?? [];
      await finish(d, ws, row.user_id, 'import', id, created[0] ?? null, 'failed', async (tx) => {
        await tx.execute(sql`
          UPDATE import_jobs SET status = 'failed', finished_at = now(), error = ${f.message}, error_code = ${f.code},
                 report = ${session ? JSON.stringify(session.report()) : null}::jsonb,
                 created_page_ids = ${`{${created.join(',')}}`}::uuid[]
           WHERE workspace_id = ${ws} AND id = ${id}`);
      });
    }
  };
}

async function loadSource(d: IoJobDeps, ws: string, row: ImportJobRow): Promise<Buffer> {
  let key = row.source_key;
  if (row.file_id) {
    // M5 보안 L-1: 실행(재시도 포함) 때도 요청한 사람이 그 파일을 볼 수 있어야 한다
    const ok = await viewableFileIds(d.db, d.perms, { userId: row.user_id, workspaceId: ws }, [
      row.file_id,
    ]);
    if (!ok.has(row.file_id))
      throw new IoFailure('IO_SOURCE_EXPIRED', '원본 파일이 없습니다. 다시 올려 주세요');
    const { rows } = await d.db.execute<{ storage_key: string }>(
      sql`SELECT storage_key FROM files WHERE workspace_id = ${ws} AND id = ${row.file_id} AND status = 'ready'`,
    );
    key = rows[0]?.storage_key ?? null;
  }
  if (!key) throw new IoFailure('IO_SOURCE_EXPIRED', '원본 파일이 없습니다. 다시 올려 주세요');
  const max =
    row.kind === 'docx'
      ? IO_LIMITS.docxMaxBytes
      : row.kind === 'confluence'
        ? IO_LIMITS.confluenceMaxBytes
        : IO_LIMITS.markdownMaxBytes;
  try {
    return await d.storage.get(key, { maxBytes: max });
  } catch (err) {
    if (/max|large|limit/i.test(String((err as Error).message)))
      throw new IoFailure('IO_TOO_LARGE', '파일이 너무 큽니다');
    throw new IoFailure('IO_SOURCE_EXPIRED', '원본 파일이 없습니다. 다시 올려 주세요');
  }
}

export function exportHandler(d: IoJobDeps): JobHandler {
  return async (job) => {
    const ws = job.workspaceId!;
    const id = String(job.payload.exportJobId);
    if (!(await claim(d.db, 'export_jobs', ws, id))) return;
    const row = (await getExportJob(d.db, ws, id)) as ExportJobRow;
    const report = progressReporter(d, ws, row.user_id, 'export_jobs', id);
    try {
      const actor = await actorOf(d.db, ws, row.user_id);
      if (!actor || !row.page_id)
        throw new IoFailure('IO_PAGE_UNAVAILABLE', '페이지를 볼 수 없습니다');
      const opts = toExportDto(row).options;
      const deps = { ...d };
      const r =
        row.kind === 'pdf'
          ? await exportPdf(
              deps,
              actor,
              row.page_id,
              opts,
              await userName(d, ws, actor.userId),
              report,
            )
          : await exportMarkdown(deps, actor, row.page_id, opts, report);
      const key = `exports/${ws}/${id}/${r.fileName.endsWith('.pdf') ? 'export.pdf' : r.fileName.endsWith('.zip') ? 'export.zip' : 'export.md'}`;
      await d.storage.put(key, r.data, r.contentType);
      await finish(d, ws, row.user_id, 'export', id, row.page_id, 'done', async (tx) => {
        await tx.execute(sql`
          UPDATE export_jobs SET status = 'done', progress = 100, finished_at = now(), result_key = ${key},
                 result_name = ${r.fileName}, result_size = ${r.data.byteLength}, page_count = ${r.pageCount},
                 expires_at = now() + make_interval(hours => ${IO_LIMITS.resultTtlHours}), error = NULL, error_code = NULL
           WHERE workspace_id = ${ws} AND id = ${id}`);
      });
    } catch (err) {
      const f = failureOf(err);
      if (f.code === 'INTERNAL') d.logger.error({ err, exportJobId: id }, 'io.export failed');
      await finish(d, ws, row.user_id, 'export', id, row.page_id, 'failed', async (tx) => {
        await tx.execute(sql`
          UPDATE export_jobs SET status = 'failed', finished_at = now(), error = ${f.message}, error_code = ${f.code}
           WHERE workspace_id = ${ws} AND id = ${id}`);
      });
    }
  };
}

async function userName(d: IoJobDeps, ws: string, userId: string) {
  const refs = await d.users.load(ws, [userId]);
  return refs.get(userId)?.name ?? '';
}

/**
 * 매시 (04 §8.11 "내보내기 결과 만료"): 만료된 결과·24시간 지난 원본·쓰이지 않은 업로드를 스토리지에서 지운다.
 * 오래 멈춘 작업(worker가 죽어 running으로 남음, 1시간)은 실패로 돌린다
 */
export async function cleanupIoResults(d: {
  db: Database;
  storage: StorageProvider;
  redis: Redis;
}) {
  // tenant-scope: 운영 정리 cron — 모든 워크스페이스의 만료된 내보내기 결과를 지운다
  const { rows: ex } = await d.db.execute<{ id: string; result_key: string }>(sql`
    SELECT id, result_key FROM export_jobs WHERE result_key IS NOT NULL AND expires_at < now() LIMIT 500`);
  if (ex.length) {
    await d.storage.delete(ex.map((r) => r.result_key));
    // tenant-scope: 위에서 고른 만료 행 ID만 (운영 정리)
    await d.db.execute(
      sql`UPDATE export_jobs SET result_key = NULL WHERE id = ANY(${`{${ex.map((r) => r.id).join(',')}}`}::uuid[])`,
    );
  }
  // tenant-scope: 운영 정리 cron (가져오기 원본 만료)
  const { rows: im } = await d.db.execute<{ id: string; source_key: string }>(sql`
    SELECT id, source_key FROM import_jobs
     WHERE source_key IS NOT NULL AND source_expires_at < now() AND status NOT IN ('queued', 'running') LIMIT 500`);
  if (im.length) {
    await d.storage.delete(im.map((r) => r.source_key));
    // tenant-scope: 위에서 고른 만료 행 ID만 (운영 정리)
    await d.db.execute(
      sql`UPDATE import_jobs SET source_key = NULL WHERE id = ANY(${`{${im.map((r) => r.id).join(',')}}`}::uuid[])`,
    );
  }
  const stale = await d.redis.zrangebyscore(IO_UPLOADS_ZSET, 0, Date.now(), 'LIMIT', 0, 500);
  if (stale.length) {
    await d.storage.delete(stale);
    await d.redis.zrem(IO_UPLOADS_ZSET, ...stale);
  }
  for (const t of ['import_jobs', 'export_jobs'])
    // tenant-scope: 운영 감시 cron — 모든 워크스페이스에서 1시간 넘게 멈춘 작업을 실패로
    await d.db.execute(sql`
      UPDATE ${sql.raw(t)} SET status = 'failed', finished_at = now(), error = '시간 초과로 중단되었습니다', error_code = 'IO_TIMEOUT'
       WHERE status = 'running' AND created_at < now() - interval '1 hour'
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.locked_at > now() - interval '10 minutes'
                          AND (j.payload->>'importJobId' = ${sql.raw(t)}.id::text OR j.payload->>'exportJobId' = ${sql.raw(t)}.id::text))`);
  return { exports: ex.length, imports: im.length, uploads: stale.length };
}
