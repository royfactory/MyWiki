import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { UserRef } from './user.js';

// WS-04 그룹. 목록은 멤버 누구나(공유·멤버 추가 자동완성), 생성·수정·삭제·멤버 변경은 관리자(workspace.manage)

export const GroupName = z.string().trim().min(1).max(80);

export const GroupDto = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Entra 그룹 ID (동기화 대상이면, Phase 2) */
  externalId: z.string().nullable(),
  memberCount: z.number().int().nonnegative(),
  createdAt: IsoDateTime,
});
export type GroupDto = z.infer<typeof GroupDto>;

/** GET /groups?q= */
export const GroupListQuery = z.object({ q: z.string().trim().max(80).default('') });
export const GroupListResponse = z.object({ items: z.array(GroupDto) });
export type GroupListResponse = z.infer<typeof GroupListResponse>;

/** GET /groups/:id — 멤버 포함 */
export const GroupDetailDto = GroupDto.extend({
  members: z.array(UserRef.extend({ email: z.string(), department: z.string().nullable() })),
});
export type GroupDetailDto = z.infer<typeof GroupDetailDto>;

/** POST /groups (같은 이름은 409 GROUP_NAME_TAKEN) */
export const CreateGroupBody = z.object({
  name: GroupName,
  userIds: z.array(z.uuid()).max(1000).default([]),
});
export type CreateGroupBody = z.input<typeof CreateGroupBody>;
/** PATCH /groups/:id */
export const UpdateGroupBody = z.object({ name: GroupName });
export type UpdateGroupBody = z.infer<typeof UpdateGroupBody>;
/** POST /groups/:id/members · DELETE /groups/:id/members (본문 같음) */
export const GroupMembersBody = z.object({ userIds: z.array(z.uuid()).min(1).max(1000) });
export type GroupMembersBody = z.infer<typeof GroupMembersBody>;
