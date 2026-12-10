import {
  maxRole,
  minRole,
  PAGE_ACTIONS,
  PROVISIONAL,
  roleAtLeast,
  type NonmemberRole,
  type PageAction,
  type PageRole,
  type TeamspaceMemberRole,
  type TeamspaceVisibility,
} from '@libro/shared';

// 04 §7.2 · 03 §20 유효 권한 계산 (순수 함수). DB에서 사실(facts)을 모으는 것은 permission.service.ts.

export interface PermFacts {
  userId: string;
  /** 사용자·워크스페이스 멤버십 활성 (규칙 1) */
  userActive: boolean;
  page: {
    /** 페이지가 휴지통에 있음 (규칙 5) */
    deleted: boolean;
    locked: boolean;
    /** boundary_page_id IS NULL (경계가 팀스페이스·개인 공간 루트) */
    atRoot: boolean;
    teamspaceId: string | null;
    ownerUserId: string | null;
  };
  /** 페이지의 팀스페이스 (개인 공간이면 null) */
  teamspace: {
    visibility: TeamspaceVisibility;
    memberRole: PageRole;
    nonmemberRole: NonmemberRole;
    archived: boolean;
  } | null;
  /** 이 팀스페이스에서 사용자의 역할 (그룹 경유 포함). 없으면 null */
  teamspaceRole: TeamspaceMemberRole | null;
  /** inherit_path 위 부여 중 사용자 subjects에 해당하는 최댓값 (규칙 2·3) */
  grantRole: PageRole | null;
}

export interface PolicyOptions {
  /** D-PERM01 */
  teamspaceOwnerSeesAll: boolean;
}
const DEFAULT_OPTIONS: PolicyOptions = { teamspaceOwnerSeesAll: PROVISIONAL.teamspaceOwnerSeesAll };

/**
 * 페이지에 대한 사용자 유효 역할 (휴지통·잠금 판단 전). null = 볼 수 없음.
 * 순서: 비활성 → 팀스페이스 소유자 → 경로 부여 최댓값 → 루트 경계면 팀스페이스 기본/비멤버/개인 공간 주인 → 보관 상한
 */
export function effectiveRole(
  f: PermFacts,
  opts: PolicyOptions = DEFAULT_OPTIONS,
): PageRole | null {
  if (!f.userActive) return null;
  let role: PageRole | null = f.grantRole;
  if (f.page.atRoot) {
    if (f.teamspace) {
      if (f.teamspaceRole) role = maxRole(role, f.teamspace.memberRole);
      else if (f.teamspace.visibility === 'open' && f.teamspace.nonmemberRole !== 'none')
        role = maxRole(role, f.teamspace.nonmemberRole);
    } else if (f.page.ownerUserId === f.userId) {
      role = 'full';
    }
  }
  // 규칙 4 팀스페이스 소유자 full (D-PERM01: 상속 끊은 페이지까지 볼지)
  if (f.teamspace && f.teamspaceRole === 'owner' && (f.page.atRoot || opts.teamspaceOwnerSeesAll))
    role = 'full';
  // 규칙 6 보관된 팀스페이스는 view 상한
  if (f.teamspace?.archived) role = minRole(role, 'view');
  return role;
}

export type Decision =
  | { allowed: true; role: PageRole }
  /** 볼 수 없음 → 404 (존재를 숨긴다) */
  | { allowed: false; reason: 'not_found'; role: null }
  /** 보이지만 역할 부족 → 403 */
  | { allowed: false; reason: 'forbidden'; role: PageRole }
  /** 보이지만 잠김 → 409 PAGE_LOCKED */
  | { allowed: false; reason: 'locked'; role: PageRole };

/** can(): 액션 판정 (04 §7.2 규칙 2·8·9) */
export function decide(
  action: PageAction,
  f: PermFacts,
  opts: PolicyOptions = DEFAULT_OPTIONS,
): Decision {
  const rule = PAGE_ACTIONS[action];
  const role = effectiveRole(f, opts);
  const isTrashAction = 'trash' in rule;
  // 휴지통 페이지는 trash.* 액션 + full만 (그 밖에는 존재를 숨긴다). 휴지통이 아닌 페이지의 trash.*도 숨긴다
  if (f.page.deleted !== isTrashAction) return { allowed: false, reason: 'not_found', role: null };
  if (!role) return { allowed: false, reason: 'not_found', role: null };
  if (f.page.deleted && role !== 'full') return { allowed: false, reason: 'not_found', role: null };
  if (!roleAtLeast(role, rule.minRole)) return { allowed: false, reason: 'forbidden', role };
  if (f.page.locked && 'lockable' in rule) return { allowed: false, reason: 'locked', role };
  return { allowed: true, role };
}
