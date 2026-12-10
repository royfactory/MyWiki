import type { DbOrTx } from '@libro/db';
import { PROVISIONAL } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidArray } from './permission.service.js';

/** 가상의 위치에 놓인 페이지의 권한 계산 입력 (PAGE-04 이동 미리보기) */
export interface HypotheticalPlacement {
  inheritPath: string[];
  atRoot: boolean;
  teamspaceId: string | null;
  ownerUserId: string | null;
}

/**
 * 이 위치의 페이지를 볼 수 있는 활성 멤버 (04 §7.2와 같은 규칙을 SQL 하나로, 보관 상한은 view라 영향 없음).
 * 이동 전·후를 비교해 늘어나는·줄어드는 사람 수를 낸다
 */
export async function viewersFor(
  db: DbOrTx,
  ws: string,
  p: HypotheticalPlacement,
): Promise<Set<string>> {
  const seesAll = PROVISIONAL.teamspaceOwnerSeesAll;
  const { rows } = await db.execute<{ id: string }>(sql`
    WITH m AS (
      SELECT u.id FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = ${ws} AND wm.deactivated_at IS NULL AND u.deactivated_at IS NULL),
    ug AS (
      SELECT gm.user_id, gm.group_id FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE g.workspace_id = ${ws}),
    tsm AS (
      SELECT t.id AS teamspace_id, COALESCE(ug.user_id, tm.subject_id) AS user_id, tm.role
        FROM teamspace_members tm JOIN teamspaces t ON t.id = tm.teamspace_id AND t.workspace_id = ${ws} AND t.deleted_at IS NULL
        LEFT JOIN ug ON tm.subject_type = 'group' AND ug.group_id = tm.subject_id
       WHERE tm.subject_type = 'user' OR ug.user_id IS NOT NULL),
    ts AS (
      SELECT id, visibility, nonmember_role FROM teamspaces
       WHERE id = ${p.teamspaceId}::uuid AND workspace_id = ${ws} AND deleted_at IS NULL)
    SELECT m.id FROM m
     WHERE EXISTS (
             SELECT 1 FROM page_grants g
              WHERE g.workspace_id = ${ws} AND g.page_id = ANY(${uuidArray(p.inheritPath)})
                AND ((g.subject_type = 'user' AND g.subject_id = m.id)
                  OR (g.subject_type = 'workspace' AND g.subject_id = ${ws})
                  OR (g.subject_type = 'group' AND EXISTS (SELECT 1 FROM ug WHERE ug.user_id = m.id AND ug.group_id = g.subject_id))
                  OR (g.subject_type = 'teamspace' AND EXISTS (SELECT 1 FROM tsm WHERE tsm.user_id = m.id AND tsm.teamspace_id = g.subject_id))))
        OR (${p.atRoot} AND EXISTS (SELECT 1 FROM ts) AND (
              EXISTS (SELECT 1 FROM tsm WHERE tsm.teamspace_id = ${p.teamspaceId}::uuid AND tsm.user_id = m.id)
              OR EXISTS (SELECT 1 FROM ts WHERE ts.visibility = 'open' AND ts.nonmember_role <> 'none')))
        OR ((${p.atRoot} OR ${seesAll}) AND EXISTS (SELECT 1 FROM ts)
              AND EXISTS (SELECT 1 FROM tsm WHERE tsm.teamspace_id = ${p.teamspaceId}::uuid AND tsm.user_id = m.id AND tsm.role = 'owner'))
        OR (${p.atRoot} AND ${p.teamspaceId}::uuid IS NULL AND m.id = ${p.ownerUserId}::uuid)`);
  return new Set(rows.map((r) => r.id));
}
