import { z } from 'zod';
import { BreadcrumbItem, PageSummary } from './page.js';
import { UserRef } from './user.js';

// LINK-01~04 멘션 자동완성 · 백링크

/** GET /mentions/suggest?q=&pageId=&limit= — 사람·페이지·날짜 통합 (LINK-01·02·03) */
export const MentionSuggestQuery = z.object({
  q: z.string().trim().max(100).default(''),
  /** 지금 쓰고 있는 페이지. 주면 사람마다 그 페이지를 볼 수 있는지(canView) 알려 준다 */
  pageId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
export type MentionSuggestQuery = z.input<typeof MentionSuggestQuery>;

export const MentionUser = UserRef.extend({
  department: z.string().nullable(),
  /** pageId를 볼 수 있는가. pageId가 없으면 null. false면 "OOO님은 이 페이지를 볼 수 없습니다 · 공유하기" */
  canView: z.boolean().nullable(),
});
export type MentionUser = z.infer<typeof MentionUser>;

/** 날짜 후보 (사용자 시간대 기준 날짜, 표시 형식은 웹이 정한다) */
export const MentionDate = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** today | tomorrow | yesterday | date(직접 입력) */
  kind: z.enum(['today', 'tomorrow', 'yesterday', 'date']),
});
export type MentionDate = z.infer<typeof MentionDate>;

export const MentionSuggestResponse = z.object({
  /** 최근 함께 일한 사람 우선 */
  users: z.array(MentionUser),
  /** 볼 수 있는 페이지만 (제목 일치, 최근 방문 우선) */
  pages: z.array(PageSummary),
  dates: z.array(MentionDate),
});
export type MentionSuggestResponse = z.infer<typeof MentionSuggestResponse>;

/** GET /pages/:id/backlinks (page.read) — 내가 볼 수 없는 페이지는 목록과 개수에서 모두 뺀다 (LINK-04) */
export const BacklinkItem = z.object({
  page: PageSummary,
  /** 언급한 페이지의 상위 경로 (볼 수 없는 상위는 hidden) */
  path: z.array(BreadcrumbItem),
  /** 언급 구절 (블록 글자, 최대 200자, 최대 3개) */
  snippets: z.array(z.object({ blockId: z.string(), text: z.string().max(200) })),
});
export type BacklinkItem = z.infer<typeof BacklinkItem>;

export const BacklinksResponse = z.object({
  items: z.array(BacklinkItem),
  total: z.number().int().nonnegative(),
});
export type BacklinksResponse = z.infer<typeof BacklinksResponse>;

/** PUT /pages/:id/follow · DELETE /pages/:id/follow (page.follow, NOTI-02). 해제는 muted로 남아 다시 자동 팔로우되지 않는다 */
export const FollowResponse = z.object({ following: z.boolean() });
export type FollowResponse = z.infer<typeof FollowResponse>;
