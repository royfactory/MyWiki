import {
  RestoreVersionResponse,
  VersionDetailDto,
  VersionDiffResponse,
  VersionListResponse,
} from '@libro/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// VER-01~03 버전 기록

export const useVersions = (pageId: string) =>
  useInfiniteQuery({
    queryKey: qk.versions(pageId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '30' });
      if (pageParam) q.set('cursor', pageParam);
      return VersionListResponse.parse(await api('GET', `/pages/${pageId}/versions?${q}`));
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 30_000,
  });

export const useVersion = (id: string | null) =>
  useQuery({
    queryKey: qk.version(id ?? ''),
    enabled: !!id,
    queryFn: async () => VersionDetailDto.parse(await api('GET', `/versions/${id}`)),
    staleTime: Infinity,
  });

export const useVersionDiff = (id: string | null, against = 'current') =>
  useQuery({
    queryKey: qk.versionDiff(id ?? '', against),
    enabled: !!id,
    queryFn: async () =>
      VersionDiffResponse.parse(
        await api('GET', `/versions/${id}/diff?${new URLSearchParams({ against })}`),
      ),
  });

export const restoreVersion = async (id: string) =>
  RestoreVersionResponse.parse(await api('POST', `/versions/${id}/restore`));
