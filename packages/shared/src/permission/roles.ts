import { z } from 'zod';

// 03 §19 · 05 §1 역할. DB CHECK 제약과 같은 목록이다 (packages/db/migrations/0001_init.sql)

/** 페이지 역할: view < comment < edit < full (PERM-01) */
export const PAGE_ROLES = ['view', 'comment', 'edit', 'full'] as const;
export const PageRole = z.enum(PAGE_ROLES);
export type PageRole = z.infer<typeof PageRole>;

/** 역할 순위. SQL에서는 같은 값의 `role_rank(text)` 함수를 쓴다 */
export const ROLE_RANK: Record<PageRole, number> = { view: 1, comment: 2, edit: 3, full: 4 };

export const roleAtLeast = (role: PageRole | null | undefined, min: PageRole): boolean =>
  !!role && ROLE_RANK[role] >= ROLE_RANK[min];

/** 둘 중 높은 역할 (null = 권한 없음) */
export function maxRole(...roles: Array<PageRole | null | undefined>): PageRole | null {
  let best: PageRole | null = null;
  for (const r of roles) if (r && (!best || ROLE_RANK[r] > ROLE_RANK[best])) best = r;
  return best;
}

/** 둘 중 낮은 역할 (보관된 팀스페이스의 view 상한 등) */
export function minRole(role: PageRole | null, cap: PageRole): PageRole | null {
  if (!role) return null;
  return ROLE_RANK[role] <= ROLE_RANK[cap] ? role : cap;
}

export const WORKSPACE_ROLES = ['owner', 'admin', 'member'] as const;
export const WorkspaceRole = z.enum(WORKSPACE_ROLES);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const TEAMSPACE_MEMBER_ROLES = ['owner', 'member'] as const;
export const TeamspaceMemberRole = z.enum(TEAMSPACE_MEMBER_ROLES);
export type TeamspaceMemberRole = z.infer<typeof TeamspaceMemberRole>;

export const TEAMSPACE_VISIBILITIES = ['open', 'closed'] as const;
export const TeamspaceVisibility = z.enum(TEAMSPACE_VISIBILITIES);
export type TeamspaceVisibility = z.infer<typeof TeamspaceVisibility>;

/** 공개 팀스페이스 비멤버 기본 권한 (WS-02, D-PERM02) */
export const NONMEMBER_ROLES = ['none', 'view', 'comment'] as const;
export const NonmemberRole = z.enum(NONMEMBER_ROLES);
export type NonmemberRole = z.infer<typeof NonmemberRole>;

/** 권한 부여 대상 (page_grants.subject_type) */
export const GRANT_SUBJECT_TYPES = ['user', 'group', 'teamspace', 'workspace'] as const;
export const GrantSubjectType = z.enum(GRANT_SUBJECT_TYPES);
export type GrantSubjectType = z.infer<typeof GrantSubjectType>;

/** 팀스페이스 멤버 대상 (teamspace_members.subject_type) */
export const TEAMSPACE_SUBJECT_TYPES = ['user', 'group'] as const;
