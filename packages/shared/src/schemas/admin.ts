import { z } from 'zod';
import { LIMITS } from '../constants/limits.js';
import { TeamspaceVisibility, WorkspaceRole } from '../permission/roles.js';
import { CursorQuery, IsoDateTime, cursorPage } from './common.js';
import { UserRef } from './user.js';
import { WorkspaceSettings } from './workspace.js';
import { PROVISIONAL } from '../defaults/provisional.js';

// ADM-01~04 관리 화면 계약 (04 §9.2 "관리"). 모든 /admin 경로는 workspace.manage(관리자·소유자),
// 관리자 지정·해제와 소유권 이전은 workspace.manage_admins(소유자만, 서비스에서 확인 → 403)

// ── ADM-01 멤버 ───────────────────────────────────────────

export const MEMBER_STATUSES = ['active', 'deactivated', 'all'] as const;

/** GET /admin/members?q=&role=&department=&status=&cursor=&limit= (이름순, 커서) */
export const AdminMemberListQuery = CursorQuery.extend({
  /** 이름·영문 이름·이메일 부분 일치 */
  q: z.string().trim().max(100).default(''),
  role: WorkspaceRole.optional(),
  /** 부서 정확히 일치 */
  department: z.string().trim().min(1).max(100).optional(),
  /** 기본 all (비활성 포함) */
  status: z.enum(MEMBER_STATUSES).default('all'),
});
export type AdminMemberListQuery = z.input<typeof AdminMemberListQuery>;

export const AdminMemberDto = UserRef.extend({
  email: z.string(),
  department: z.string().nullable(),
  title: z.string().nullable(),
  role: WorkspaceRole,
  active: z.boolean(),
  deactivatedAt: IsoDateTime.nullable(),
  /** 마지막 접속 (세션 마지막 사용 시각, 없으면 null) */
  lastSeenAt: IsoDateTime.nullable(),
  joinedAt: IsoDateTime,
  /** 개인 공간 페이지 수 (휴지통 제외) — 비활성 사용자 넘기기 안내용 */
  privatePageCount: z.number().int().nonnegative(),
  /** Entra 계정이 연결되었는가 (AUTH-02) */
  sso: z.boolean(),
});
export type AdminMemberDto = z.infer<typeof AdminMemberDto>;

export const AdminMemberListResponse = cursorPage(AdminMemberDto).extend({
  /** 부서 필터 목록 (워크스페이스의 모든 부서, 이름순) */
  departments: z.array(z.string()),
});
export type AdminMemberListResponse = z.infer<typeof AdminMemberListResponse>;

/**
 * PATCH /admin/members/:id {role?, active?}
 * - role: admin ↔ member 만 (소유자만 지정·해제, 아니면 403). owner는 POST /admin/ownership-transfer로만
 * - 자기 자신의 역할 변경·비활성화는 409 ADMIN_SELF_CHANGE, 소유자 비활성화는 409 WORKSPACE_LAST_OWNER
 * - 관리자·소유자 비활성화는 소유자만 (403)
 * - active=false: 즉시 모든 세션 폐기 → 이벤트·공동 편집 연결 종료(4001), 검색·멘션·공유·사용자 검색·알림 대상에서 빠짐. 페이지는 그대로
 */
export const UpdateAdminMemberBody = z
  .object({ role: z.enum(['admin', 'member']).optional(), active: z.boolean().optional() })
  .refine((b) => b.role !== undefined || b.active !== undefined, '바꿀 값이 없습니다');
export type UpdateAdminMemberBody = z.infer<typeof UpdateAdminMemberBody>;

export const AdminMemberResponse = z.object({ member: AdminMemberDto });
export type AdminMemberResponse = z.infer<typeof AdminMemberResponse>;

/**
 * POST /admin/members/:id/transfer-private {toUserId} — 비활성 사용자의 개인 공간 페이지(휴지통 포함)를
 * 대상(활성 멤버)의 개인 공간 맨 끝으로 옮긴다(감사 로그). 원래 사람이 활성이면 409 MEMBER_NOT_DEACTIVATED
 */
export const TransferPrivateBody = z.object({ toUserId: z.uuid() });
export type TransferPrivateBody = z.infer<typeof TransferPrivateBody>;
export const TransferPrivateResponse = z.object({
  /** 옮긴 최상위 페이지 */
  rootPageIds: z.array(z.uuid()),
  /** 하위 포함 옮긴 페이지 수 */
  pageCount: z.number().int().nonnegative(),
});
export type TransferPrivateResponse = z.infer<typeof TransferPrivateResponse>;

/** POST /admin/ownership-transfer {toUserId} (소유자만) — 대상은 소유자, 나는 관리자가 된다 */
export const OwnershipTransferBody = z.object({ toUserId: z.uuid() });
export type OwnershipTransferBody = z.infer<typeof OwnershipTransferBody>;
export const OwnershipTransferResponse = z.object({
  from: AdminMemberDto,
  to: AdminMemberDto,
});
export type OwnershipTransferResponse = z.infer<typeof OwnershipTransferResponse>;

// ── ADM-02 팀스페이스 ─────────────────────────────────────

/** GET /admin/teamspaces?q=&archived=&cursor=&limit= (비공개 포함, 이름순) */
export const AdminTeamspaceListQuery = CursorQuery.extend({
  q: z.string().trim().max(50).default(''),
  /** 기본 all */
  archived: z.enum(['all', 'active', 'archived']).default('all'),
});
export type AdminTeamspaceListQuery = z.input<typeof AdminTeamspaceListQuery>;

/** 관리자에게 보이는 팀스페이스 (03 §19.2 ⁵ 이름·소유자·멤버 수만 — 내용·설명 없음) */
export const AdminTeamspaceDto = z.object({
  id: z.uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  visibility: TeamspaceVisibility,
  archivedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  owners: z.array(UserRef),
  /** 직접 + 그룹 경유 사용자 수 */
  memberCount: z.number().int().nonnegative(),
  /** 내가 멤버인가 (아니면 비공개 내용을 보려면 join-as-admin) */
  isMember: z.boolean(),
});
export type AdminTeamspaceDto = z.infer<typeof AdminTeamspaceDto>;

export const AdminTeamspaceListResponse = cursorPage(AdminTeamspaceDto);
export type AdminTeamspaceListResponse = z.infer<typeof AdminTeamspaceListResponse>;

/**
 * PATCH /admin/teamspaces/:id {archived?, ownerUserId?}
 * - archived: 보관·해제 (WS-02)
 * - ownerUserId: 그 사람을 소유자로 지정(멤버가 아니면 추가). 기존 소유자는 그대로
 */
export const UpdateAdminTeamspaceBody = z
  .object({ archived: z.boolean().optional(), ownerUserId: z.uuid().optional() })
  .refine((b) => b.archived !== undefined || b.ownerUserId !== undefined, '바꿀 값이 없습니다');
export type UpdateAdminTeamspaceBody = z.infer<typeof UpdateAdminTeamspaceBody>;

export const AdminTeamspaceResponse = z.object({
  teamspace: AdminTeamspaceDto,
  seq: z.number().int().nonnegative().nullable(),
});
export type AdminTeamspaceResponse = z.infer<typeof AdminTeamspaceResponse>;
// DELETE /admin/teamspaces/:id → { seq } (소프트 삭제, 감사 로그)
// POST /admin/teamspaces/:id/join-as-admin → AdminTeamspaceResponse (D-ADM01: 나를 멤버로 추가, 감사 로그 teamspace.admin_joined)

// ── ADM-03 워크스페이스 설정 ──────────────────────────────

/** 관리 화면에서 바꿀 수 있는 설정 (mailAllowedDomains는 운영 설정이라 뺀다) */
export const EditableWorkspaceSettings = WorkspaceSettings.pick({
  teamspaceCreation: true,
  maxFileMb: true,
  trashDays: true,
  reviewMonths: true,
  emailDefault: true,
});

export const AdminWorkspaceDto = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** 서명된 로고 URL (없으면 null → 기본 표시) */
  logoUrl: z.string().nullable(),
  settings: EditableWorkspaceSettings,
});
export type AdminWorkspaceDto = z.infer<typeof AdminWorkspaceDto>;

/**
 * PATCH /admin/workspace {name?, settings?: 부분} — 바뀐 값만 감사 로그(workspace.settings_changed: {before, after})
 * trashDays 7~90, maxFileMb 1~2048, reviewMonths 1~36
 * 로고: PUT /admin/workspace/logo (본문 = image/jpeg|png|webp 바이트, 5MB) · DELETE /admin/workspace/logo → AdminWorkspaceDto
 */
export const UpdateAdminWorkspaceBody = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    settings: z
      .object({
        teamspaceCreation: z.enum(['all', 'admins']),
        maxFileMb: z.number().int().min(1).max(2048),
        trashDays: z.number().int().min(7).max(90),
        reviewMonths: z.number().int().min(1).max(36),
        emailDefault: z.boolean(),
      })
      .partial()
      .optional(),
  })
  .refine((b) => b.name !== undefined || b.settings !== undefined, '바꿀 값이 없습니다');
export type UpdateAdminWorkspaceBody = z.infer<typeof UpdateAdminWorkspaceBody>;

/** GET /workspaces/:id/logo?v=&exp=&sig= (public, 서명) → 302 */
export const WorkspaceLogoQuery = z.object({
  v: z.string().min(1).max(100),
  exp: z.coerce.number().int(),
  sig: z.string().min(1).max(100),
});

// ── ADM-04 감사 로그 ──────────────────────────────────────

/** 감사 로그 종류 (필터 목록·i18n 키). 서버가 기록하는 action 값 전체 */
export const AUDIT_ACTIONS = [
  // 권한 (PERM)
  'page.grant_added',
  'page.grant_changed',
  'page.grant_removed',
  'page.inherit_changed',
  'access_request.approved',
  'access_request.denied',
  // 페이지
  'page.purged',
  'page.moved_across',
  'page.verified',
  'page.unverified',
  // VRF-01 페이지 활동 기록 (GET /pages/:id/activity)
  'page.locked',
  'page.unlocked',
  'page.moved',
  'page.version_restored',
  'page.trashed',
  'page.restored',
  // DB CSV (DB-08)
  'db.csv_imported',
  'db.csv_exported',
  // 가져오기·내보내기 (IO, M5 — io.service가 작업을 만들 때 page.imported · page.exported로 기록)
  'page.imported',
  'page.exported',
  // 멤버 (ADM-01)
  'member.role_changed',
  'member.deactivated',
  'member.reactivated',
  'member.private_transferred',
  'workspace.ownership_transferred',
  // 팀스페이스 (WS-02·03, ADM-02)
  'teamspace.created',
  'teamspace.settings_changed',
  'teamspace.archived',
  'teamspace.unarchived',
  'teamspace.deleted',
  'teamspace.members_added',
  'teamspace.member_role_changed',
  'teamspace.member_removed',
  'teamspace.joined',
  'teamspace.left',
  'teamspace.owner_assigned',
  'teamspace.admin_joined',
  // 그룹 (WS-04)
  'group.created',
  'group.renamed',
  'group.deleted',
  'group.members_added',
  'group.members_removed',
  // 설정 (ADM-03)
  'workspace.settings_changed',
  'workspace.logo_changed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * GET /admin/audit-logs?from=&to=&actorId=&action=&cursor=&limit= (최신순)
 * from·to: ISO 시각(to는 미포함). action: 정확히 일치하거나 `teamspace.`처럼 점으로 끝나면 접두사
 */
export const AuditLogQuery = CursorQuery.extend({
  from: IsoDateTime.optional(),
  to: IsoDateTime.optional(),
  actorId: z.uuid().optional(),
  action: z
    .string()
    .trim()
    .regex(/^[a-z_]+(\.[a-z_]*)?$/)
    .max(60)
    .optional(),
});
export type AuditLogQuery = z.input<typeof AuditLogQuery>;

export const AuditLogDto = z.object({
  id: z.uuid(),
  action: z.string(),
  /** 행위자 (시스템 작업이면 null) */
  actor: UserRef.nullable(),
  targetType: z.string().nullable(),
  targetId: z.uuid().nullable(),
  data: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type AuditLogDto = z.infer<typeof AuditLogDto>;

export const AuditLogListResponse = cursorPage(AuditLogDto);
export type AuditLogListResponse = z.infer<typeof AuditLogListResponse>;

/**
 * GET /admin/audit-logs/export?from=&to=&actorId=&action= → text/csv; charset=utf-8 (BOM, 최대 행 수 AUDIT_EXPORT_MAX)
 * 열: 시각(UTC ISO), 행위자 이름, 행위자 이메일, 종류, 대상 종류, 대상 ID, IP, 내용(JSON). 수식 주입 방지(= + - @ 탭 CR 앞에 ')
 */
export const AuditLogExportQuery = AuditLogQuery.omit({ cursor: true, limit: true });
export const AUDIT_EXPORT_MAX = PROVISIONAL.auditExportMax; // D-ADM02

/** 기본 목록 크기 */
export const ADMIN_PAGE_SIZE = LIMITS.pageSizeDefault;
