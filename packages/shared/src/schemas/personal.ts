import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { PageIcon, PageKind, PageSummary } from './page.js';
import { UserRef } from './user.js';

// PAGE-07 즐겨찾기·최근·홈, WS-03 사이드바 순서·숨김. 권한을 잃은 페이지는 자동으로 빠진다

export const FavoriteItem = z.object({
  pageId: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  kind: PageKind,
  teamspaceId: z.uuid().nullable(),
  sortKey: z.string(),
});
export type FavoriteItem = z.infer<typeof FavoriteItem>;

/** GET /me/favorites · PUT 응답 */
export const FavoritesResponse = z.object({ items: z.array(FavoriteItem) });
export type FavoritesResponse = z.infer<typeof FavoritesResponse>;

/**
 * PUT /me/favorites — 즐겨찾기 전체 목록(순서대로)으로 바꾼다. 추가·삭제·정렬 모두 이것으로.
 * 볼 수 없는 페이지 ID는 조용히 빠진다 (존재를 드러내지 않음)
 */
export const PutFavoritesBody = z.object({ pageIds: z.array(z.uuid()).max(500) });
export type PutFavoritesBody = z.infer<typeof PutFavoritesBody>;

export const RecentItem = z.object({ page: PageSummary, visitedAt: IsoDateTime });
export type RecentItem = z.infer<typeof RecentItem>;

/** GET /me/recent?limit= (최근 방문 최대 50) */
export const RecentQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(50) });
export const RecentResponse = z.object({ items: z.array(RecentItem) });
export type RecentResponse = z.infer<typeof RecentResponse>;

/** POST /pages/:id/visit → 204 (page.read) */

/** GET /home (PAGE-07): 최근 방문, 내가 최근 편집, 나를 멘션, 검토 기한이 다가오는 내 페이지 */
export const HomeResponse = z.object({
  recentVisits: z.array(RecentItem),
  recentlyEdited: z.array(z.object({ page: PageSummary, editedAt: IsoDateTime })),
  mentions: z.array(
    z.object({
      page: PageSummary,
      mentionedAt: IsoDateTime,
      mentionedBy: UserRef.nullable(),
      /** 블록 링크 이동용 (…/p/<id>#b-<blockId>) */
      blockId: z.string(),
    }),
  ),
  /** M3(VRF) 전까지 빈 배열 */
  reviewsDue: z.array(
    z.object({
      page: PageSummary,
      expiresAt: IsoDateTime,
      /** 만료 지남(expired) / 곧 만료(due_soon) — M3 디자인 검토 */
      status: z.enum(['due_soon', 'expired']).optional(),
    }),
  ),
});
export type HomeResponse = z.infer<typeof HomeResponse>;
/** 홈 섹션별 최대 개수 */
export const HOME_SECTION_LIMIT = 12;

/** GET /me/sidebar · PUT /me/sidebar (WS-03 사이드바 팀스페이스 순서·숨김, 사용자별) */
export const SidebarState = z.object({
  teamspaceOrder: z.array(z.uuid()).max(500),
  hiddenTeamspaces: z.array(z.uuid()).max(500),
});
export type SidebarState = z.infer<typeof SidebarState>;
