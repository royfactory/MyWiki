import type { Database, DbOrTx } from '@libro/db';
import { extract, type JSONContent } from '@libro/editor';
import { PROVISIONAL, type VersionReason } from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { uuidArray } from '../../common/permission/permission.service.js';

// VER-01 버전 스냅샷 (04 §6.5). 유휴 10분 / 연속 30분 (D-VER01) / 복원·가져오기 직전.
// collab이 저장할 때 편집 기록을 Redis에 남기고(recordEdit), worker cron이 판단한다(versionTick).

const editKey = (pageId: string) => `collab:edit:${pageId}`;
const EDIT_SET = 'collab:edit:pages';
const EDIT_TTL_SEC = 2 * 3600;

/** 지금 page_documents 상태를 스냅샷으로. 직전 버전과 content_hash가 같으면 건너뛴다(null) */
export async function snapshotPage(
  db: DbOrTx,
  ws: string,
  pageId: string,
  reason: VersionReason,
  editors: string[],
): Promise<string | null> {
  const { rows } = await db.execute<{
    ydoc_state: Buffer;
    content_json: JSONContent;
    content_hash: string | null;
    title: string;
  }>(sql`
    SELECT d.ydoc_state, d.content_json, d.content_hash, p.title FROM page_documents d JOIN pages p ON p.id = d.page_id
     WHERE d.page_id = ${pageId} AND d.workspace_id = ${ws}`);
  const d = rows[0];
  if (!d) return null;
  const hash = d.content_hash ?? '';
  const { rows: last } = await db.execute<{ content_hash: string }>(sql`
    SELECT content_hash FROM page_versions WHERE workspace_id = ${ws} AND page_id = ${pageId} ORDER BY created_at DESC, id DESC LIMIT 1`);
  if (last[0]?.content_hash === hash) return null;
  const id = uuidv7();
  await db.execute(sql`
    INSERT INTO page_versions (id, page_id, workspace_id, ydoc_state, content_json, title, content_hash, editors, reason)
    VALUES (${id}, ${pageId}, ${ws}, ${d.ydoc_state}, ${JSON.stringify(d.content_json)}::jsonb, ${d.title}, ${hash},
            ${uuidArray([...new Set(editors)])}, ${reason})`);
  // 버전이 참조하는 첨부 (파일 권한·고아 정리, 05 §3.12)
  const fileIds = extract(d.content_json).fileIds.filter((f) => /^[0-9a-f-]{36}$/i.test(f));
  if (fileIds.length)
    await db.execute(sql`
      INSERT INTO version_attachments (version_id, file_id)
      SELECT ${id}, f.id FROM files f WHERE f.workspace_id = ${ws} AND f.id = ANY(${uuidArray(fileIds)}) ON CONFLICT DO NOTHING`);
  return id;
}

/** collab 저장 때: 편집 시각·편집자 기록 */
export async function recordEdit(
  redis: Redis,
  ws: string,
  pageId: string,
  editors: string[],
  now = Date.now(),
) {
  const key = editKey(pageId);
  const prev = await redis.hgetall(key);
  const merged = [
    ...new Set([...(prev.editors ? (JSON.parse(prev.editors) as string[]) : []), ...editors]),
  ];
  await redis
    .multi()
    .hset(key, {
      ws,
      first: prev.first ?? String(now),
      last: String(now),
      editors: JSON.stringify(merged),
    })
    .expire(key, EDIT_TTL_SEC)
    .sadd(EDIT_SET, pageId)
    .exec();
}

/** worker cron: 유휴·연속 기준을 넘은 문서를 스냅샷. 만든 수 */
export async function versionTick(db: Database, redis: Redis, now = Date.now()): Promise<number> {
  const idleMs = PROVISIONAL.versionIdleMinutes * 60_000;
  const intervalMs = PROVISIONAL.versionIntervalMinutes * 60_000;
  let made = 0;
  for (const pageId of await redis.smembers(EDIT_SET)) {
    const h = await redis.hgetall(editKey(pageId));
    if (!h.ws || !h.last) {
      await redis.srem(EDIT_SET, pageId);
      continue;
    }
    const editors = h.editors ? (JSON.parse(h.editors) as string[]) : [];
    const last = Number(h.last);
    const first = Number(h.first ?? h.last);
    if (now - last >= idleMs) {
      if (await snapshotPage(db, h.ws, pageId, 'idle', editors)) made++;
      await redis.multi().del(editKey(pageId)).srem(EDIT_SET, pageId).exec();
    } else if (now - first >= intervalMs) {
      if (await snapshotPage(db, h.ws, pageId, 'interval', editors)) made++;
      await redis.hset(editKey(pageId), { first: String(now), editors: '[]' });
    }
  }
  return made;
}
