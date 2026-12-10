import type { DbOrTx } from '@libro/db';
import {
  workspaceActionAllowed,
  WORKSPACE_ACTION_NAMES,
  type NonmemberRole,
  type PageRole,
  type TeamspaceMemberRole,
  type TeamspaceSummary,
  type TeamspaceVisibility,
  type WorkspaceAction,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { isoOrNull } from '../../common/db/time.js';
import type { Actor } from '../../common/auth/context.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { PermissionService } from '../../common/permission/permission.service.js';

export type TeamspaceRow = {
  id: string;
  workspace_id: string;
  name: string;
  icon: string | null;
  description: string | null;
  visibility: TeamspaceVisibility;
  member_role: PageRole;
  nonmember_role: NonmemberRole;
  archived_at: Date | null;
  deleted_at: Date | null;
  created_by: string | null;
  created_at: Date;
};

export async function getTeamspace(
  db: DbOrTx,
  ws: string,
  id: string,
): Promise<TeamspaceRow | null> {
  const { rows } = await db.execute<TeamspaceRow>(sql`
    SELECT id, workspace_id, name, icon, description, visibility, member_role, nonmember_role, archived_at, deleted_at, created_by, created_at
      FROM teamspaces WHERE workspace_id = ${ws} AND id = ${id} AND deleted_at IS NULL`);
  return rows[0] ?? null;
}

export interface TeamspaceAccess {
  row: TeamspaceRow;
  myRole: TeamspaceMemberRole | null;
  /** 내용(페이지)을 볼 수 있는가: 공개 또는 멤버 */
  canSeeContent: boolean;
  allowed: (a: WorkspaceAction) => boolean;
  allowedActions: WorkspaceAction[];
}

/**
 * 팀스페이스 접근 (03 §19.2). 존재가 안 보이면 404 (비공개 비멤버, 관리자는 ⁵ 이름·멤버 수만 볼 수 있다)
 */
export async function teamspaceAccess(
  db: DbOrTx,
  perms: PermissionService,
  actor: Actor,
  id: string,
  opts: { teamspaceCreation?: 'all' | 'admins' } = {},
): Promise<TeamspaceAccess> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError('NOT_FOUND');
  const row = await getTeamspace(db, actor.workspaceId, id);
  if (!row) throw new DomainError('NOT_FOUND');
  const subj = await perms.subjects(actor);
  const myRole = subj.teamspaces[id] ?? null;
  const isAdmin = actor.workspaceRole === 'admin' || actor.workspaceRole === 'owner';
  if (row.visibility === 'closed' && !myRole && !isAdmin) throw new DomainError('NOT_FOUND');
  const allowed = (a: WorkspaceAction) =>
    workspaceActionAllowed(a, {
      workspaceRole: actor.workspaceRole,
      teamspaceRole: myRole,
      ...(opts.teamspaceCreation ? { teamspaceCreation: opts.teamspaceCreation } : {}),
    });
  return {
    row,
    myRole,
    canSeeContent: row.visibility === 'open' || !!myRole,
    allowed,
    allowedActions: WORKSPACE_ACTION_NAMES.filter(
      (a) => a.startsWith('teamspace.') && a !== 'teamspace.create' && allowed(a),
    ),
  };
}

export const teamspaceSummary = (t: TeamspaceRow): TeamspaceSummary => ({
  id: t.id,
  name: t.name,
  icon: t.icon,
  visibility: t.visibility,
  archivedAt: isoOrNull(t.archived_at),
});

/** 팀스페이스에 속한 사용자 (직접 + 그룹 경유). 이벤트 받는 사람·권한 재평가 범위 */
export async function teamspaceUserIds(db: DbOrTx, ws: string, id: string): Promise<string[]> {
  const { rows } = await db.execute<{ user_id: string }>(sql`
    SELECT tm.subject_id AS user_id FROM teamspace_members tm WHERE tm.teamspace_id = ${id} AND tm.subject_type = 'user'
    UNION
    SELECT gm.user_id FROM teamspace_members tm JOIN group_members gm ON gm.group_id = tm.subject_id
      JOIN groups g ON g.id = gm.group_id AND g.workspace_id = ${ws}
     WHERE tm.teamspace_id = ${id} AND tm.subject_type = 'group'`);
  return rows.map((r) => r.user_id);
}
