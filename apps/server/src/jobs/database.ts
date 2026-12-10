import type { Database } from '@libro/db';
import type {
  CsvAppendBody,
  CsvImportBody,
  DbPropertyType,
  PropertyConfig,
  WorkspaceRole,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Actor } from '../common/auth/context.js';
import type { CsvService } from '../modules/databases/csv.service.js';
import type { DatabasesService } from '../modules/databases/databases.service.js';
import type { Publisher } from '../realtime/publisher/publisher.js';
import type { JobHandler } from './runner.js';

// M4 DB 작업 (worker): 타입 변환(DB-02), 큰 CSV 가져오기(DB-08). 실행할 때의 권한으로 다시 확인한다

async function actorOf(db: Database, ws: string, userId: string): Promise<Actor | null> {
  const { rows } = await db.execute<{ role: WorkspaceRole }>(sql`
    SELECT m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ${ws} AND m.user_id = ${userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL`);
  return rows[0] ? { userId, sessionId: '', workspaceId: ws, workspaceRole: rows[0].role } : null;
}

export function convertPropertyHandler(deps: {
  db: Database;
  dbs: DatabasesService;
  publisher: Publisher;
}): JobHandler {
  return async (job) => {
    const ws = job.workspaceId!;
    const p = job.payload as {
      databaseId: string;
      propertyId: string;
      type: DbPropertyType;
      config: PropertyConfig;
      actorId: string;
    };
    let result: Record<string, unknown>;
    try {
      result = await deps.dbs.runConvert(ws, p);
    } catch (err) {
      await deps.db.execute(
        sql`UPDATE db_properties SET converting = false WHERE id = ${p.propertyId}`,
      );
      result = { error: (err as Error).message };
    }
    await deps.publisher.run(async (_tx, ev) => {
      ev.emit(
        ws,
        'job.completed',
        { kind: 'users', userIds: [p.actorId] },
        { jobId: job.id, kind: 'db.convert_property', result },
      );
    });
  };
}

export function importCsvHandler(deps: {
  db: Database;
  csv: CsvService;
  publisher: Publisher;
}): JobHandler {
  return async (job) => {
    const ws = job.workspaceId!;
    const p = job.payload as
      | { mode: 'new'; actorId: string; body: CsvImportBody }
      | { mode: 'append'; actorId: string; databaseId: string; body: CsvAppendBody };
    const actor = await actorOf(deps.db, ws, p.actorId);
    if (!actor) return;
    // M4 웹: 큰 CSV도 진행률 (5% 단위로만 발행)
    let last = -1;
    const onProgress = async (progress: number) => {
      if (last >= 0 && progress < last + 5) return;
      last = progress;
      await deps.publisher.run(async (_tx, ev) => {
        ev.emit(
          ws,
          'job.progress',
          { kind: 'users', userIds: [p.actorId] },
          { jobId: job.id, kind: 'db.import_csv', progress },
        );
      });
    };
    let result: Record<string, unknown>;
    try {
      await onProgress(0);
      result =
        p.mode === 'new'
          ? await deps.csv.importNew(actor, p.body, { inWorker: true, onProgress })
          : await deps.csv.append(actor, p.databaseId, p.body, { inWorker: true, onProgress });
    } catch (err) {
      result = { error: (err as Error).message };
    }
    await deps.publisher.run(async (_tx, ev) => {
      ev.emit(
        ws,
        'job.completed',
        { kind: 'users', userIds: [p.actorId] },
        { jobId: job.id, kind: 'db.import_csv', progress: 100, result },
      );
    });
  };
}
