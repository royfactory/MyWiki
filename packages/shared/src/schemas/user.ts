import { z } from 'zod';

/** 다른 사용자 표시용 최소 정보 (만든 사람·편집자·멤버) */
export const UserRef = z.object({
  id: z.uuid(),
  name: z.string(),
  /** 서명된 아바타 URL(192px). 없으면 null → 이니셜 표시 */
  avatarUrl: z.string().nullable(),
});
export type UserRef = z.infer<typeof UserRef>;

/**
 * GET /users?q=&limit= — 멘션·공유·팀스페이스 멤버 추가 자동완성 (LINK-01, PERM-04, WS-03).
 * 같은 워크스페이스의 활성 멤버만(비활성 제외). q는 이름·영문 이름·이메일 부분 일치, 없으면 이름순
 */
export const UserSearchQuery = z.object({
  q: z.string().trim().max(100).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type UserSearchQuery = z.input<typeof UserSearchQuery>;

export const UserSearchItem = UserRef.extend({
  email: z.string(),
  department: z.string().nullable(),
  title: z.string().nullable(),
});
export type UserSearchItem = z.infer<typeof UserSearchItem>;

export const UserSearchResponse = z.object({ items: z.array(UserSearchItem) });
export type UserSearchResponse = z.infer<typeof UserSearchResponse>;
