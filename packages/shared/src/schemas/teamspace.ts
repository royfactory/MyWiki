import { z } from 'zod';
import { PROVISIONAL } from '../defaults/provisional.js';
import {
  NonmemberRole,
  PageRole,
  TeamspaceMemberRole,
  TeamspaceVisibility,
} from '../permission/roles.js';
import { WORKSPACE_ACTIONS, type WorkspaceAction } from '../permission/actions.js';
import { IsoDateTime } from './common.js';
import { UserRef } from './user.js';

// WS-02 · WS-03 팀스페이스 계약 (04 §9.2). 비공개 팀스페이스 비멤버에게는 모든 경로가 404

export const TEAMSPACE_NAME_MAX = 50;
export const TeamspaceName = z.string().trim().min(1).max(TEAMSPACE_NAME_MAX);
/** 이모지 아이콘 */
export const TeamspaceIcon = z.string().min(1).max(16);

const TeamspaceActionEnum = z.enum(
  Object.keys(WORKSPACE_ACTIONS) as [WorkspaceAction, ...WorkspaceAction[]],
);

export const TeamspaceDto = z.object({
  id: z.uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  description: z.string().nullable(),
  visibility: TeamspaceVisibility,
  /** 멤버 기본 권한 (기본 edit) */
  memberRole: PageRole,
  /** 공개일 때 비멤버 기본 권한 (기본 view, D-PERM02) */
  nonmemberRole: NonmemberRole,
  archivedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  createdBy: UserRef.nullable(),
  /** 내 역할 (그룹 경유 포함). 비멤버면 null */
  myRole: TeamspaceMemberRole.nullable(),
  memberCount: z.number().int().nonnegative(),
  /** 내가 이 팀스페이스에서 할 수 있는 동작 (03 §19.2) */
  allowedActions: z.array(TeamspaceActionEnum),
});
export type TeamspaceDto = z.infer<typeof TeamspaceDto>;

/** GET /teamspaces?archived= — 볼 수 있는 팀스페이스(공개 전부 + 멤버인 비공개). archived=true면 보관된 것만 */
export const TeamspaceListQuery = z.object({
  archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export const TeamspaceListResponse = z.object({ items: z.array(TeamspaceDto) });
export type TeamspaceListResponse = z.infer<typeof TeamspaceListResponse>;

/** POST /teamspaces (WS-02). 만든 사람이 소유자. 이름은 워크스페이스 안에서 고유(409 TEAMSPACE_NAME_TAKEN) */
export const CreateTeamspaceBody = z.object({
  name: TeamspaceName,
  icon: TeamspaceIcon.optional(),
  description: z.string().trim().max(500).optional(),
  visibility: TeamspaceVisibility.default('open'),
  memberRole: PageRole.default('edit'),
  nonmemberRole: NonmemberRole.default(PROVISIONAL.openTeamspaceNonmemberRole),
});
export type CreateTeamspaceBody = z.input<typeof CreateTeamspaceBody>;

/** PATCH /teamspaces/:id (teamspace.manage) */
export const UpdateTeamspaceBody = z
  .object({
    name: TeamspaceName,
    icon: TeamspaceIcon.nullable(),
    description: z.string().trim().max(500).nullable(),
    visibility: TeamspaceVisibility,
    memberRole: PageRole,
    nonmemberRole: NonmemberRole,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdateTeamspaceBody = z.infer<typeof UpdateTeamspaceBody>;

/** 생성·수정·보관·해제·참여·나가기 응답 */
export const TeamspaceMutationResponse = z.object({
  teamspace: TeamspaceDto,
  seq: z.number().int().nullable(),
});
export type TeamspaceMutationResponse = z.infer<typeof TeamspaceMutationResponse>;

/** DELETE /teamspaces/:id (teamspace.archive) 응답 */
export const SeqResponse = z.object({ seq: z.number().int().nullable() });
export type SeqResponse = z.infer<typeof SeqResponse>;

// ── 멤버 (WS-03) ─────────────────────────────────────────

export const TeamspaceMemberDto = z.discriminatedUnion('subjectType', [
  z.object({
    subjectType: z.literal('user'),
    subjectId: z.uuid(),
    role: TeamspaceMemberRole,
    name: z.string(),
    email: z.string(),
    department: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    addedAt: IsoDateTime,
  }),
  z.object({
    subjectType: z.literal('group'),
    subjectId: z.uuid(),
    /** 그룹은 소유자가 될 수 없다 */
    role: z.literal('member'),
    name: z.string(),
    memberCount: z.number().int().nonnegative(),
    addedAt: IsoDateTime,
  }),
]);
export type TeamspaceMemberDto = z.infer<typeof TeamspaceMemberDto>;

/** GET /teamspaces/:id/members */
export const TeamspaceMemberListResponse = z.object({ items: z.array(TeamspaceMemberDto) });
export type TeamspaceMemberListResponse = z.infer<typeof TeamspaceMemberListResponse>;

/** POST /teamspaces/:id/members (teamspace.manage). 이미 있으면 역할만 바꾼다. 그룹 owner는 400 */
export const AddTeamspaceMembersBody = z.object({
  members: z
    .array(
      z.object({
        subjectType: z.enum(['user', 'group']),
        subjectId: z.uuid(),
        role: TeamspaceMemberRole.default('member'),
      }),
    )
    .min(1)
    .max(100)
    .refine(
      (l) => l.every((m) => !(m.subjectType === 'group' && m.role === 'owner')),
      '그룹은 소유자가 될 수 없습니다',
    ),
});
export type AddTeamspaceMembersBody = z.input<typeof AddTeamspaceMembersBody>;

/** PATCH /teamspaces/:id/members/:subjectId — 마지막 소유자 강등은 409 TEAMSPACE_LAST_OWNER */
export const UpdateTeamspaceMemberBody = z.object({ role: TeamspaceMemberRole });
export type UpdateTeamspaceMemberBody = z.infer<typeof UpdateTeamspaceMemberBody>;

/** 멤버 추가·변경·제거 응답 (DELETE /teamspaces/:id/members/:subjectId 포함) */
export const TeamspaceMembersMutationResponse = z.object({
  items: z.array(TeamspaceMemberDto),
  seq: z.number().int().nullable(),
});
export type TeamspaceMembersMutationResponse = z.infer<typeof TeamspaceMembersMutationResponse>;

/** 이벤트·사이드바용 요약 */
export const TeamspaceSummary = TeamspaceDto.pick({
  id: true,
  name: true,
  icon: true,
  visibility: true,
  archivedAt: true,
});
export type TeamspaceSummary = z.infer<typeof TeamspaceSummary>;
