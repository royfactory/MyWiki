import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import { WorkspaceSettings } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { audit } from '../../common/audit.js';
import type { Logger } from '../../common/infra/logger.js';
import { fullHolders } from '../../common/permission/holders.js';
import { uuidArray, type PermissionService } from '../../common/permission/permission.service.js';
import type { Publisher } from '../../realtime/publisher/publisher.js';

/**
 * VER-04 영구 삭제: 휴지통 묶음의 루트와 그 아래를 지운다(CASCADE: 본문·버전·부여·파생·댓글, 트리거가 tombstone).
 * 다른 페이지·버전이 참조하지 않는 첨부는 스토리지에서도 지운다. 감사 로그(ADM-04). 지운 페이지 수
 */
export async function purgeTrashRoot(
  deps: {
    db: Database;
    storage: StorageProvider;
    publisher: Publisher;
    logger: Logger;
    perms: PermissionService;
  },
  ws: string,
  rootId: string,
  actorId: string | null,
): Promise<{ count: number; seq: number | null }> {
  const { rows: ids } = await deps.db.execute<{ id: string }>(sql`
    SELECT id FROM pages WHERE workspace_id = ${ws} AND (id = ${rootId} OR ${rootId} = ANY(ancestor_ids))`);
  const pageIds = ids.map((r) => r.id);
  if (!pageIds.length) return { count: 0, seq: null };
  // 이 페이지들만 참조하는 파일 (처음 올린 페이지 또는 첨부, 다른 페이지 첨부·버전 참조 없음)
  const { rows: files } = await deps.db.execute<{
    id: string;
    storage_key: string;
    thumb_keys: Record<string, string> | null;
  }>(sql`
    SELECT f.id, f.storage_key, f.thumb_keys FROM files f
     WHERE f.workspace_id = ${ws}
       AND (f.page_id = ANY(${uuidArray(pageIds)}) OR EXISTS (SELECT 1 FROM page_attachments a WHERE a.file_id = f.id AND a.page_id = ANY(${uuidArray(pageIds)})))
       AND NOT EXISTS (SELECT 1 FROM page_attachments a WHERE a.file_id = f.id AND NOT (a.page_id = ANY(${uuidArray(pageIds)})))
       AND NOT EXISTS (SELECT 1 FROM version_attachments va JOIN page_versions v ON v.id = va.version_id
                        WHERE va.file_id = f.id AND NOT (v.page_id = ANY(${uuidArray(pageIds)})))`);
  const { rows: info } = await deps.db.execute<{ title: string }>(
    sql`SELECT title FROM pages WHERE workspace_id = ${ws} AND id = ${rootId}`,
  );
  const holders = await fullHolders(deps.db, deps.perms, ws, rootId, { ignoreTrash: true });
  if (actorId && !holders.includes(actorId)) holders.push(actorId);
  const { events } = await deps.publisher.run(async (tx, ev) => {
    if (files.length)
      await tx.execute(
        sql`DELETE FROM files WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(files.map((f) => f.id))})`,
      );
    await tx.execute(sql`DELETE FROM pages WHERE workspace_id = ${ws} AND id = ${rootId}`);
    ev.emit(
      ws,
      'page.purged',
      { kind: 'pages', pageIds: [rootId] },
      { pageIds: [rootId], _userIds: holders },
    );
    await audit(tx, {
      workspaceId: ws,
      actorId,
      action: 'page.purged',
      targetType: 'page',
      targetId: rootId,
      data: {
        title: info[0]?.title ?? '',
        count: pageIds.length,
        files: files.length,
        system: actorId === null,
      },
    });
  });
  const keys = files.flatMap((f) => [f.storage_key, ...Object.values(f.thumb_keys ?? {})]);
  if (keys.length)
    await deps.storage
      .delete(keys)
      .catch((err) => deps.logger.warn({ err }, 'trash: 스토리지 삭제 실패'));
  return { count: pageIds.length, seq: events[0]?.seq ?? null };
}

/** cron: 워크스페이스 보관 기간(trashDays, 기본 30일)이 지난 묶음을 영구 삭제. 지운 루트 수 */
export async function purgeExpiredTrash(
  deps: Parameters<typeof purgeTrashRoot>[0],
): Promise<number> {
  const { rows: wss } = await deps.db.execute<{ id: string; settings: unknown }>(
    sql`SELECT id, settings FROM workspaces`,
  );
  let n = 0;
  for (const w of wss) {
    const days = WorkspaceSettings.parse(w.settings ?? {}).trashDays;
    const { rows } = await deps.db.execute<{ id: string }>(sql`
      SELECT id FROM pages WHERE workspace_id = ${w.id} AND deleted_at IS NOT NULL AND trash_origin IS NOT NULL
         AND deleted_at < now() - make_interval(days => ${days}) LIMIT 200`);
    for (const r of rows) {
      await purgeTrashRoot(deps, w.id, r.id, null);
      n++;
    }
  }
  return n;
}
