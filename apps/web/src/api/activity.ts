import { PageActivityResponse } from '@libro/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// VRF-01 페이지 활동 기록: GET /pages/:id/activity?cursor=&limit= (최신순)

export const ACTIVITY_PAGE_SIZE = 20;

export const usePageActivity = (pageId: string) =>
  useInfiniteQuery({
    queryKey: qk.pageActivity(pageId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
      if (pageParam) q.set('cursor', pageParam);
      return PageActivityResponse.parse(await api('GET', `/pages/${pageId}/activity?${q}`));
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 15_000,
  });
