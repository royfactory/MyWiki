import type { DbOrTx } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import { sql } from 'drizzle-orm';
import { fileIdsOf, stripFileNodes } from '../../collab/file-nodes.js';
import {
  type PermissionService,
  type PermSubject,
  uuidArray,
} from '../../common/permission/permission.service.js';

// M3·M4 보안 높음 1: 서버가 본문을 옮기는 경로(템플릿 저장·적용, 버전 복원, 블록 옮기기)의 파일 권한.
// 파일을 볼 수 있다 = 처음 올린 페이지(files.page_id) 또는 첨부된 페이지 중 하나를 볼 수 있다 (FILE-03과 같은 규칙)

/** actor가 볼 수 있는 fileId */
export async function viewableFileIds(
  db: DbOrTx,
  perms: PermissionService,
  actor: PermSubject,
  fileIds: string[],
): Promise<Set<string>> {
  const ok = new Set<string>();
  if (!fileIds.length) return ok;
  const { rows } = await db.execute<{ file_id: string; page_id: string }>(sql`
    SELECT f.id AS file_id, f.page_id FROM files f
     WHERE f.workspace_id = ${actor.workspaceId} AND f.id = ANY(${uuidArray(fileIds)}) AND f.page_id IS NOT NULL
    UNION
    SELECT a.file_id, a.page_id FROM page_attachments a
     WHERE a.workspace_id = ${actor.workspaceId} AND a.file_id = ANY(${uuidArray(fileIds)})`);
  const memo = new Map();
  for (const r of rows) {
    if (ok.has(r.file_id)) continue;
    if (await perms.pageRole(actor, r.page_id, memo)) ok.add(r.file_id);
  }
  return ok;
}

/** 페이지에 지금 첨부된 fileId */
export async function attachedFileIds(db: DbOrTx, ws: string, pageId: string | null) {
  if (!pageId) return [];
  const { rows } = await db.execute<{ file_id: string }>(
    sql`SELECT file_id FROM page_attachments WHERE workspace_id = ${ws} AND page_id = ${pageId}`,
  );
  return rows.map((r) => r.file_id);
}

/** 버전이 참조하던 fileId (그 페이지의 옛 첨부) */
export async function versionFileIds(db: DbOrTx, versionId: string) {
  const { rows } = await db.execute<{ file_id: string }>(
    sql`SELECT file_id FROM version_attachments WHERE version_id = ${versionId}`,
  );
  return rows.map((r) => r.file_id);
}

/** 본문에서 actor가 볼 수 없고 extra에도 없는 파일 노드를 뺀다 */
export async function stripUnviewableFiles(
  db: DbOrTx,
  perms: PermissionService,
  actor: PermSubject,
  json: JSONContent,
  extra: readonly string[] = [],
): Promise<JSONContent> {
  const ids = fileIdsOf(json);
  if (!ids.length) return json;
  const allowed = await viewableFileIds(db, perms, actor, ids);
  for (const e of extra) allowed.add(e.toLowerCase());
  return ids.every((i) => allowed.has(i)) ? json : stripFileNodes(json, allowed);
}
