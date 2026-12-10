import {
  CreatePageResponse,
  DuplicatePageResponse,
  MoveBlocksResponse,
  MovePageResponse,
  MovePreviewResponse,
  PageDto,
  PageInfo,
  SharedWithMeResponse,
  TrashPageResponse,
  TreeResponse,
  UpdatePageResponse,
  type CreatePageBody,
  type MovePageBody,
  type PageLocation,
  type UpdatePageBody,
} from '@libro/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { uuidv7 } from 'uuidv7';
import { api, ApiError } from './client';
import { qk, scopeKey, type TreeScope } from './keys';

// PAGE-01~06 (04 §9.2). 제목·본문은 collab으로만 바뀐다(REST PATCH에 title 없음)

export const TREE_PAGE_SIZE = 200;

/** PAGE-03 트리 자식 (지연 로딩, 200개씩 + 더 보기) */
export function useTreeChildren(scope: TreeScope, parentId: string | null, enabled = true) {
  return useInfiniteQuery({
    queryKey: qk.tree(scopeKey(scope), parentId),
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: String(TREE_PAGE_SIZE) });
      if (parentId) q.set('parentId', parentId);
      if (pageParam) q.set('cursor', pageParam);
      const path =
        'teamspaceId' in scope ? `/teamspaces/${scope.teamspaceId}/tree` : '/private/tree';
      return TreeResponse.parse(await api('GET', `${path}?${q}`));
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 60_000,
  });
}

export function useSharedWithMe() {
  return useQuery({
    queryKey: qk.sharedWithMe,
    queryFn: async () => SharedWithMeResponse.parse(await api('GET', '/shared-with-me?limit=200')),
    staleTime: 60_000,
  });
}

export const fetchPage = async (id: string) => PageDto.parse(await api('GET', `/pages/${id}`));

export function usePage(id: string | undefined) {
  return useQuery({
    queryKey: qk.page(id ?? ''),
    enabled: !!id,
    queryFn: () => fetchPage(id!),
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status < 500),
    staleTime: 30_000,
  });
}

export function usePageInfo(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: qk.pageInfo(id ?? ''),
    enabled: !!id && enabled,
    queryFn: async () => PageInfo.parse(await api('GET', `/pages/${id}/info`)),
  });
}

export async function createPage(body: CreatePageBody) {
  const id = body.id ?? uuidv7();
  return CreatePageResponse.parse(
    await api('POST', '/pages', { body: { ...body, id }, headers: { 'idempotency-key': id } }),
  );
}

export async function updatePage(id: string, body: UpdatePageBody) {
  return UpdatePageResponse.parse(await api('PATCH', `/pages/${id}`, { body }));
}

export async function trashPage(id: string) {
  return TrashPageResponse.parse(await api('DELETE', `/pages/${id}`));
}

export async function movePage(id: string, body: MovePageBody) {
  return MovePageResponse.parse(await api('POST', `/pages/${id}/move`, { body }));
}

export async function movePreview(id: string, to: PageLocation) {
  const q = new URLSearchParams();
  if (to.parentId) q.set('parentId', to.parentId);
  if (to.teamspaceId) q.set('teamspaceId', to.teamspaceId);
  if (to.private) q.set('private', 'true');
  return MovePreviewResponse.parse(await api('GET', `/pages/${id}/move-preview?${q}`));
}

export async function duplicatePage(id: string) {
  return DuplicatePageResponse.parse(
    await api('POST', `/pages/${id}/duplicate`, { body: { includeChildren: true } }),
  );
}

/** BLK-06 최상위 블록을 다른 페이지 끝으로 (원본·대상 page.edit) */
export async function moveBlocks(sourcePageId: string, targetPageId: string, blockIds: string[]) {
  return MoveBlocksResponse.parse(
    await api('POST', `/pages/${sourcePageId}/blocks/move-to`, {
      body: { targetPageId, blockIds },
    }),
  );
}

export async function visitPage(id: string) {
  try {
    await api('POST', `/pages/${id}/visit`);
  } catch {
    // 최근 기록은 실패해도 화면에 영향 없음
  }
}
