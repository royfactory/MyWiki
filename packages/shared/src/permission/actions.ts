import type { PageRole, TeamspaceMemberRole, WorkspaceRole } from './roles.js';

// 03 §19 권한 매트릭스 → 액션 표. 서버 can()과 웹 UI 활성화가 같은 표를 쓴다.
// 이름 규칙: `<리소스>.<동작>` (07 §3)

export interface PageActionRule {
  /** 필요한 최소 페이지 역할 (03 §19.1) */
  minRole: PageRole;
  /** ¹ 잠긴 페이지에서는 불가 (PAGE-05, 04 §7.2 규칙 8) */
  lockable?: true;
  /** 휴지통 화면 전용 동작 (03 §20 규칙 5: 휴지통 페이지는 full만, trash.* 만) */
  trash?: true;
  /** 쓰기 동작 — 보관된 팀스페이스(view 상한)에서는 자연히 막힌다. UI 표시용 */
  write?: true;
}

/** 03 §19.1 페이지 역할별 동작 */
export const PAGE_ACTIONS = {
  /** 페이지·본문·속성 읽기 */
  'page.read': { minRole: 'view' },
  /** 버전 목록·미리 보기 */
  'version.read': { minRole: 'view' },
  /** 내보내기(Markdown·PDF·CSV) */
  'page.export': { minRole: 'view' },
  'page.favorite': { minRole: 'view' },
  'page.follow': { minRole: 'view' },
  /** 댓글 쓰기·답글·해결 */
  'comment.create': { minRole: 'comment', write: true },
  'comment.resolve': { minRole: 'comment', write: true },
  /** 자기 댓글 편집·삭제 (작성자 확인은 서비스에서) */
  'comment.edit_own': { minRole: 'comment', write: true },
  /** 본문·제목·아이콘·커버 편집 ¹ */
  'page.edit': { minRole: 'edit', lockable: true, write: true },
  /** DB 행 추가·셀 편집·속성·보기 변경 */
  'db.edit': { minRole: 'edit', write: true },
  /** 하위 페이지 생성 */
  'page.create_child': { minRole: 'edit', write: true },
  /** 이 아래로 가져오기 */
  'page.import': { minRole: 'edit', write: true },
  /** 버전 복원 ¹ */
  'version.restore': { minRole: 'edit', lockable: true, write: true },
  /** 템플릿으로 저장(내 템플릿) */
  'template.save': { minRole: 'edit' },
  /** 이동 (원래·새 부모 page.create_child도 서비스에서 확인) */
  'page.move': { minRole: 'full', write: true },
  /** 삭제(휴지통으로) */
  'page.trash': { minRole: 'full', write: true },
  /** 휴지통에서 읽기·복원·영구 삭제 */
  'trash.read': { minRole: 'full', trash: true },
  'trash.restore': { minRole: 'full', trash: true, write: true },
  'trash.purge': { minRole: 'full', trash: true, write: true },
  /** 공유(부여 추가·변경·삭제) ² 자기 역할보다 높은 역할은 줄 수 없음(서비스) */
  'page.share': { minRole: 'full', write: true },
  /** 상속 끊기·다시 켜기 */
  'page.inherit': { minRole: 'full', write: true },
  'page.lock': { minRole: 'full', write: true },
  /** 검증 표시·해제 ³ 팀스페이스 소유자도 가능(소유자는 full) */
  'page.verify': { minRole: 'full', write: true },
  /** 남의 댓글 삭제 */
  'comment.delete_any': { minRole: 'full', write: true },
} as const satisfies Record<string, PageActionRule>;

export type PageAction = keyof typeof PAGE_ACTIONS;
export const PAGE_ACTION_NAMES = Object.keys(PAGE_ACTIONS) as PageAction[];

export const isPageAction = (a: string): a is PageAction => a in PAGE_ACTIONS;

// ── 03 §19.2 워크스페이스·팀스페이스 동작 ─────────────────────────

/** 워크스페이스 동작을 판단할 때의 행위자 정보 */
export interface WorkspaceActorFacts {
  workspaceRole: WorkspaceRole;
  /** 대상 팀스페이스에서의 역할 (없으면 null). 그룹을 통한 멤버십 포함 */
  teamspaceRole?: TeamspaceMemberRole | null;
  /** 워크스페이스 설정 teamspaceCreation (⁴) */
  teamspaceCreation?: 'all' | 'admins';
}

type Who = 'member' | 'teamspaceMember' | 'teamspaceOwner' | 'admin' | 'owner';

/** ◯ 인 행위자. 순서: 멤버 · 팀스페이스 멤버 · 팀스페이스 소유자 · 관리자 · 소유자 */
export const WORKSPACE_ACTIONS = {
  /** ⁴ 설정이 "모든 멤버"일 때 멤버도 */
  'teamspace.create': ['member', 'admin', 'owner'],
  /** 공개 팀스페이스 보기·참여 */
  'teamspace.join_open': ['member', 'teamspaceMember', 'teamspaceOwner', 'admin', 'owner'],
  /** 비공개 팀스페이스 존재 보기. ⁵ 관리자는 이름·소유자·멤버 수만 */
  'teamspace.see_closed': ['teamspaceMember', 'teamspaceOwner', 'admin', 'owner'],
  /** 팀스페이스 최상위 페이지 생성. ⁶ 관리자도 멤버여야 */
  'teamspace.create_root_page': ['teamspaceMember', 'teamspaceOwner'],
  /** 팀스페이스 설정·기본 권한·멤버 관리 */
  'teamspace.manage': ['teamspaceOwner', 'admin', 'owner'],
  /** 팀스페이스 보관·삭제 */
  'teamspace.archive': ['teamspaceOwner', 'admin', 'owner'],
  'template.manage_teamspace': ['teamspaceMember', 'teamspaceOwner', 'admin', 'owner'],
  'template.manage_workspace': ['admin', 'owner'],
  /** 그룹 관리, 멤버 비활성화, 워크스페이스 설정, 감사 로그 */
  'workspace.manage': ['admin', 'owner'],
  /** 관리자 지정·해제, 소유권 이전 */
  'workspace.manage_admins': ['owner'],
} as const satisfies Record<string, readonly Who[]>;

export type WorkspaceAction = keyof typeof WORKSPACE_ACTIONS;
export const WORKSPACE_ACTION_NAMES = Object.keys(WORKSPACE_ACTIONS) as WorkspaceAction[];
export const isWorkspaceAction = (a: string): a is WorkspaceAction => a in WORKSPACE_ACTIONS;

/** 03 §19.2 판정 (각주 ⁴ 포함). 서버와 웹이 같이 쓴다 */
export function workspaceActionAllowed(action: WorkspaceAction, f: WorkspaceActorFacts): boolean {
  const allowed = WORKSPACE_ACTIONS[action] as readonly Who[];
  const who = new Set<Who>(['member']);
  if (f.workspaceRole === 'admin') who.add('admin');
  if (f.workspaceRole === 'owner') who.add('owner');
  if (f.teamspaceRole === 'member') who.add('teamspaceMember');
  if (f.teamspaceRole === 'owner') who.add('teamspaceOwner');
  if (action === 'teamspace.create' && f.workspaceRole === 'member')
    return (f.teamspaceCreation ?? 'all') === 'all';
  return [...who].some((w) => allowed.includes(w));
}

/**
 * 경로 권한 분류 (PERM-06). 모든 REST 경로는 이 중 하나를 가져야 한다(@Perm/@Public).
 * - public: 로그인 없이 (헬스, 로그인, 토큰 갱신)
 * - self: 로그인한 사용자 자신의 데이터 (/me, 세션, 부트스트랩, 이벤트 티켓)
 * - member: 워크스페이스 활성 멤버면 누구나 (목록은 visibleClause로 거른다)
 * - 페이지 액션 · 워크스페이스 액션
 */
export type RouteAccess = 'public' | 'self' | 'member' | PageAction | WorkspaceAction;
