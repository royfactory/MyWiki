import type { DbOrTx } from '@libro/db';
import { sql } from 'drizzle-orm';
import { uuidArray, type PermissionService } from './permission.service.js';

/**
 * 이 페이지에 full을 가진 활성 사용자 (접근 요청 받는 사람 PERM-05, 검토 알림 VRF-02).
 * 후보(팀스페이스 소유자·멤버 기본이 full이면 멤버·경로 위 full 부여 대상·개인 공간 주인)를 모은 뒤 can()으로 확인한다
 */
export async function fullHolders(
  db: DbOrTx,
  perms: PermissionService,
  ws: string,
  pageId: string,
  opts: { ignoreTrash?: boolean } = {},
): Promise<string[]> {
  const { rows: pr } = await db.execute<{
    inherit_path: string[];
    teamspace_id: string | null;
    owner_user_id: string | null;
  }>(
    sql`SELECT inherit_path, teamspace_id, owner_user_id FROM pages WHERE id = ${pageId} AND workspace_id = ${ws}`,
  );
  const p = pr[0];
  if (!p) return [];
  const { rows } = await db.execute<{ uid: string }>(sql`
    SELECT g.subject_id AS uid FROM page_grants g
     WHERE g.workspace_id = ${ws} AND g.page_id = ANY(${uuidArray(p.inherit_path)}) AND g.role = 'full' AND g.subject_type = 'user'
    UNION SELECT gm.user_id FROM page_grants g JOIN group_members gm ON gm.group_id = g.subject_id
     WHERE g.workspace_id = ${ws} AND g.page_id = ANY(${uuidArray(p.inherit_path)}) AND g.role = 'full' AND g.subject_type = 'group'
    UNION SELECT tm.subject_id FROM teamspace_members tm JOIN teamspaces t ON t.id = tm.teamspace_id
     WHERE tm.teamspace_id = ${p.teamspace_id}::uuid AND tm.subject_type = 'user' AND (tm.role = 'owner' OR t.member_role = 'full')
    UNION SELECT ${p.owner_user_id}::uuid WHERE ${p.teamspace_id}::uuid IS NULL AND ${p.owner_user_id}::uuid IS NOT NULL`);
  const out: string[] = [];
  for (const r of rows) {
    if (!r.uid) continue;
    const subj = { userId: r.uid, workspaceId: ws };
    const role = opts.ignoreTrash
      ? await perms.roleIgnoringTrash(subj, pageId)
      : await perms.pageRole(subj, pageId);
    if (role === 'full') out.push(r.uid);
  }
  return out;
}

/** 팀스페이스 사용자 소유자 (full 보유자가 없을 때의 대체 받는 사람) */
export async function teamspaceOwners(db: DbOrTx, teamspaceId: string | null): Promise<string[]> {
  if (!teamspaceId) return [];
  const { rows } = await db.execute<{ uid: string }>(sql`
    SELECT subject_id AS uid FROM teamspace_members WHERE teamspace_id = ${teamspaceId} AND subject_type = 'user' AND role = 'owner'`);
  return rows.map((r) => r.uid);
}
