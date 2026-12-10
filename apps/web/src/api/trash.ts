import {
  PurgeTrashResponse,
  RestoreTrashResponse,
  TrashListResponse,
  TrashPageDto,
} from '@libro/shared';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';
import { upsertTreeItem } from './tree-cache';

// VER-04 휴지통

export const useTrash = (q: string) =>
  useInfiniteQuery({
    queryKey: qk.trash(q),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const p = new URLSearchParams({ q, limit: '50' });
      if (pageParam) p.set('cursor', pageParam);
      return TrashListResponse.parse(await api('GET', `/trash?${p}`));
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  });

export const useTrashPage = (pageId: string, enabled = true) =>
  useQuery({
    queryKey: qk.trashPage(pageId),
    enabled,
    retry: false,
    queryFn: async () => TrashPageDto.parse(await api('GET', `/trash/${pageId}`)),
  });

export async function restoreTrash(qc: QueryClient, pageId: string) {
  const r = RestoreTrashResponse.parse(await api('POST', `/trash/${pageId}/restore`));
  upsertTreeItem(qc, r.treeItem);
  void qc.invalidateQueries({ queryKey: qk.trashAll });
  qc.removeQueries({ queryKey: qk.trashPage(pageId) });
  qc.removeQueries({ queryKey: qk.page(pageId) });
  qc.removeQueries({ queryKey: qk.pageRef(pageId) });
  return r;
}

export async function purgeTrash(qc: QueryClient, pageId: string) {
  const r = PurgeTrashResponse.parse(await api('DELETE', `/trash/${pageId}`));
  void qc.invalidateQueries({ queryKey: qk.trashAll });
  qc.removeQueries({ queryKey: qk.trashPage(pageId) });
  return r;
}
