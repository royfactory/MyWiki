import { QuickSearchResponse, SearchResponse, type SearchFilters } from '@libro/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// SRCH-01~04 (04 §8.4). 강조는 오프셋 [start, end)

export const useQuickSearch = (q: string, enabled: boolean) =>
  useQuery({
    queryKey: qk.quickSearch(q),
    enabled,
    queryFn: async ({ signal }) =>
      QuickSearchResponse.parse(
        await api('GET', `/search/quick?${new URLSearchParams({ q, limit: '10' })}`, { signal }),
      ).items,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

export const useSearch = (q: string, filters: SearchFilters) =>
  useInfiniteQuery({
    queryKey: qk.search(JSON.stringify({ q, filters })),
    enabled: q.trim().length > 0,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      SearchResponse.parse(
        await api('POST', '/search', {
          body: { q, filters, limit: 20, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
