import { z } from 'zod';
import { GrantSubjectType, PageRole } from '../permission/roles.js';
import { IsoDateTime } from './common.js';

// PERM-02~05 공유·상속·접근 요청 (04 §7.4)

/** 부여 대상 표시 */
export const AccessSubject = z.object({
  type: GrantSubjectType,
  /** workspace면 워크스페이스 ID */
  id: z.uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  /** group·teamspace 인원 */
  memberCount: z.number().int().nonnegative().nullable(),
});
export type AccessSubject = z.infer<typeof AccessSubject>;

/**
 * 부여 출처 (PERM-04):
 * - direct: 이 페이지의 직접 부여 (copiedFromInherit = 상속 끊기로 복사된 것)
 * - inherited: 상위 페이지의 부여 (pageTitle=null이면 내가 못 보는 상위 → "상위 페이지에서 상속")
 * - teamspace_member · teamspace_nonmember: 팀스페이스 기본 권한 (경계가 팀스페이스 루트일 때)
 * - teamspace_owner: 팀스페이스 소유자 full (D-PERM01) · private_owner: 개인 공간 주인
 */
export const AccessSource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('direct'), grantId: z.uuid(), copiedFromInherit: z.boolean() }),
  z.object({ type: z.literal('inherited'), pageId: z.uuid(), pageTitle: z.string().nullable() }),
  z.object({ type: z.literal('teamspace_member'), teamspaceId: z.uuid() }),
  z.object({ type: z.literal('teamspace_nonmember'), teamspaceId: z.uuid() }),
  z.object({ type: z.literal('teamspace_owner'), teamspaceId: z.uuid() }),
  z.object({ type: z.literal('private_owner') }),
]);
export type AccessSource = z.infer<typeof AccessSource>;

export const AccessEntry = z.object({
  subject: AccessSubject,
  role: PageRole,
  source: AccessSource,
});
export type AccessEntry = z.infer<typeof AccessEntry>;

/** GET /pages/:id/access (page.read) — 유효 부여와 출처. 바꿀 수 있는 것은 direct 뿐 */
export const PageAccessResponse = z.object({
  pageId: z.uuid(),
  inherit: z.boolean(),
  /** 가장 가까운 상속 경계 (자기 포함). null = 팀스페이스·개인 공간 루트 */
  boundaryPageId: z.uuid().nullable(),
  myRole: PageRole,
  /** page.share (full) */
  canShare: z.boolean(),
  entries: z.array(AccessEntry),
});
export type PageAccessResponse = z.infer<typeof PageAccessResponse>;

/** POST /pages/:id/grants (page.share). 자기 역할보다 높은 역할은 줄 수 없다. 이미 있으면 역할을 바꾼다 */
export const CreateGrantBody = z
  .object({
    subjectType: GrantSubjectType,
    /** workspace면 생략 */
    subjectId: z.uuid().optional(),
    role: PageRole,
  })
  .refine((v) => v.subjectType === 'workspace' || !!v.subjectId, 'subjectId가 필요합니다');
export type CreateGrantBody = z.infer<typeof CreateGrantBody>;
/** PATCH /pages/:id/grants/:grantId */
export const UpdateGrantBody = z.object({ role: PageRole });
export type UpdateGrantBody = z.infer<typeof UpdateGrantBody>;
/** 부여 추가·변경·삭제, 상속 변경 응답 */
export const AccessMutationResponse = z.object({
  access: PageAccessResponse,
  seq: z.number().int().nullable(),
});
export type AccessMutationResponse = z.infer<typeof AccessMutationResponse>;

/** PUT /pages/:id/inherit (page.inherit). 끄면 현재 유효 부여를 직접 부여로 복사하고 끈 사람의 full을 남긴다 */
export const SetInheritBody = z.object({ inherit: z.boolean() });
export type SetInheritBody = z.infer<typeof SetInheritBody>;

/** GET /pages/:id/inherit-preview?inherit=true|false — 바꾸면 하위 포함 늘어나는·줄어드는 사람 수 */
export const InheritPreviewQuery = z.object({
  inherit: z.enum(['true', 'false']).transform((v) => v === 'true'),
});
export type InheritPreviewQuery = z.input<typeof InheritPreviewQuery>;
export const InheritPreviewResponse = z.object({
  gainedViewers: z.number().int().nonnegative(),
  lostViewers: z.number().int().nonnegative(),
  /** 끌 때 직접 부여로 복사될 부여 수 */
  copiedGrants: z.number().int().nonnegative(),
  approximate: z.boolean(),
});
export type InheritPreviewResponse = z.infer<typeof InheritPreviewResponse>;

/**
 * POST /access-requests (PERM-05). 페이지가 없거나 이미 볼 수 있어도 같은 응답(202)을 준다(존재 여부 숨김).
 * 같은 사람·같은 페이지는 24시간에 1번 (그 안의 요청은 조용히 무시)
 */
export const CreateAccessRequestBody = z.object({
  pageId: z.uuid(),
  reason: z.string().trim().max(200).optional(),
});
export type CreateAccessRequestBody = z.infer<typeof CreateAccessRequestBody>;
export const AccessRequestAccepted = z.object({ accepted: z.literal(true) });
export type AccessRequestAccepted = z.infer<typeof AccessRequestAccepted>;

/** POST /access-requests/:id/approve {role} · /deny (그 페이지 page.share, 역할은 자기 역할 이하) */
export const ApproveAccessRequestBody = z.object({ role: PageRole });
export type ApproveAccessRequestBody = z.infer<typeof ApproveAccessRequestBody>;
export const AccessRequestDto = z.object({
  id: z.uuid(),
  pageId: z.uuid(),
  status: z.enum(['pending', 'approved', 'denied']),
  decidedRole: PageRole.nullable(),
  decidedAt: IsoDateTime.nullable(),
});
export type AccessRequestDto = z.infer<typeof AccessRequestDto>;
