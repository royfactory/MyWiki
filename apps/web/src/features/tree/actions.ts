import type {
  FavoriteItem,
  MovePageBody,
  MovePreviewReason,
  PageLocation,
  TreeItem,
} from '@libro/shared';
import type { QueryClient } from '@tanstack/react-query';
import { generateKeyBetween } from 'fractional-indexing';
import { create } from 'zustand';
import { qk } from '../../api/keys';
import { createPage, duplicatePage, movePage, movePreview, trashPage } from '../../api/pages';
import { setFavoritesOptimistic } from '../../api/personal';
import { findTreeItem, removeFromTrees, scopeOf, upsertTreeItem } from '../../api/tree-cache';
import { useTreeStore } from '../../stores/tree';

// 사이드바 트리 동작: 새 페이지, 이동(미리보기 확인), 복제, 휴지통, 즐겨찾기. 화면 문구는 호출하는 쪽이 토스트로

export interface MoveRequest {
  pageId: string;
  title: string;
  /** 새 위치 */
  to: PageLocation;
  /** 형제 사이 위치 */
  afterId?: string;
  beforeId?: string;
}

export interface PendingMove extends MoveRequest {
  gainedViewers: number;
  lostViewers: number;
  crossTeamspace: boolean;
  descendantCount: number;
  reasons: MovePreviewReason[];
  /** 계산이 상한을 넘어 일부만 셌다 → "약" */
  approximate: boolean;
}

export type MoveOutcome =
  { kind: 'moved' | 'confirm' | 'blocked' } | { kind: 'hidden'; count: number };

/** 확인이 필요한 이동 (권한 범위가 바뀜, PAGE-04) */
export const useMoveConfirm = create<{ pending: PendingMove | null }>(() => ({ pending: null }));

const listKeyOf = (to: PageLocation) =>
  qk.tree(
    to.teamspaceId ? `ts:${to.teamspaceId}` : to.private ? 'private' : '',
    to.parentId ?? null,
  );

/** 낙관적 위치: 지금 캐시의 형제 정렬 키 사이에 새 키를 만든다 (서버 응답으로 바로 덮인다) */
function optimisticItem(qc: QueryClient, req: MoveRequest): TreeItem | null {
  const item = findTreeItem(qc, req.pageId);
  if (!item) return null;
  let parent: { teamspaceId: string | null; parentId: string | null };
  if (req.to.parentId) {
    const p = findTreeItem(qc, req.to.parentId);
    parent = { teamspaceId: p?.teamspaceId ?? item.teamspaceId, parentId: req.to.parentId };
  } else parent = { teamspaceId: req.to.teamspaceId ?? null, parentId: null };
  const key = req.to.parentId ? qk.tree(scopeOf(parent), req.to.parentId) : listKeyOf(req.to);
  const data = qc.getQueryData<{ pages: { items: TreeItem[] }[] }>(key);
  const siblings = (data?.pages.flatMap((p) => p.items) ?? []).filter((s) => s.id !== req.pageId);
  let sortKey: string;
  try {
    if (req.afterId) {
      const i = siblings.findIndex((s) => s.id === req.afterId);
      sortKey = generateKeyBetween(siblings[i]?.sortKey ?? null, siblings[i + 1]?.sortKey ?? null);
    } else if (req.beforeId) {
      const i = siblings.findIndex((s) => s.id === req.beforeId);
      sortKey = generateKeyBetween(siblings[i - 1]?.sortKey ?? null, siblings[i]?.sortKey ?? null);
    } else sortKey = generateKeyBetween(siblings.at(-1)?.sortKey ?? null, null);
  } catch {
    sortKey = item.sortKey;
  }
  return { ...item, ...parent, sortKey };
}

/** 미리보기 → (확인 필요 없으면) 바로 이동. 권한 범위가 바뀌면 확인창(useMoveConfirm). 숨은 하위가 있으면 옮길 수 없다 */
export async function requestMove(qc: QueryClient, req: MoveRequest): Promise<MoveOutcome> {
  const preview = await movePreview(req.pageId, req.to);
  if (preview.hiddenDescendants > 0 || preview.reason === 'hidden_descendants')
    return { kind: 'hidden', count: preview.hiddenDescendants };
  if (!preview.allowed) return { kind: 'blocked' };
  if (
    preview.crossTeamspace ||
    preview.gainedViewers > 0 ||
    preview.lostViewers > 0 ||
    preview.reasons.length > 0
  ) {
    useMoveConfirm.setState({
      pending: {
        ...req,
        gainedViewers: preview.gainedViewers,
        lostViewers: preview.lostViewers,
        crossTeamspace: preview.crossTeamspace,
        descendantCount: preview.descendantCount,
        reasons: preview.reasons,
        approximate: preview.approximate,
      },
    });
    return { kind: 'confirm' };
  }
  await doMove(qc, req);
  return { kind: 'moved' };
}

/** UX-06 낙관적 이동: 먼저 옮겨 보이고 실패하면 트리를 다시 받는다(되돌림) */
export async function doMove(qc: QueryClient, req: MoveRequest) {
  const optimistic = optimisticItem(qc, req);
  if (optimistic) upsertTreeItem(qc, optimistic);
  if (req.to.parentId) useTreeStore.getState().setExpanded(req.to.parentId, true);
  const body = {
    ...req.to,
    ...(req.afterId ? { afterId: req.afterId } : {}),
    ...(req.beforeId ? { beforeId: req.beforeId } : {}),
  } as MovePageBody;
  try {
    const res = await movePage(req.pageId, body);
    upsertTreeItem(qc, res.treeItem);
    void qc.invalidateQueries({ queryKey: qk.page(req.pageId) });
  } catch (e) {
    void qc.invalidateQueries({ queryKey: qk.treeAll });
    throw e;
  }
}

/** PAGE-01 새 페이지 (위치: 부모 아래 | 팀스페이스 최상위 | 개인 공간). 트리에 바로 넣고 펼친다 */
/**
 * QA B1: 방금 만든 페이지 → 열리면 제목에 포커스. 화면이 한 번 더 마운트돼도(StrictMode 이중 초기화, 페이지 다시 받기)
 * 놓치지 않게 만든 뒤 잠깐(JUST_CREATED_MS) 동안은 계속 참이다
 */
const JUST_CREATED_MS = 15_000;
const justCreated = new Map<string, number>();
export const markJustCreated = (id: string) => void justCreated.set(id, Date.now());
export const consumeJustCreated = (id: string) => {
  const at = justCreated.get(id);
  if (at === undefined) return false;
  if (Date.now() - at > JUST_CREATED_MS) {
    justCreated.delete(id);
    return false;
  }
  return true;
};

export async function newPage(qc: QueryClient, to: PageLocation): Promise<string> {
  const res = await createPage(to);
  markJustCreated(res.page.id);
  upsertTreeItem(qc, res.treeItem);
  qc.setQueryData(qk.page(res.page.id), res.page);
  const store = useTreeStore.getState();
  if (to.parentId) store.setExpanded(to.parentId, true);
  if (to.teamspaceId) store.setExpanded(`ts:${to.teamspaceId}`, true);
  if (to.private) store.setExpanded('private', true);
  return res.page.id;
}

export async function duplicate(qc: QueryClient, pageId: string) {
  const res = await duplicatePage(pageId);
  if (res.mode === 'sync') upsertTreeItem(qc, res.treeItem);
  return res;
}

export async function trash(qc: QueryClient, pageId: string) {
  const res = await trashPage(pageId);
  removeFromTrees(qc, [pageId]);
  qc.setQueryData<FavoriteItem[]>(qk.favorites, (f) => f?.filter((x) => x.pageId !== pageId));
  return res;
}

export async function toggleFavorite(
  qc: QueryClient,
  page: {
    id: string;
    title: string;
    icon: TreeItem['icon'];
    kind?: FavoriteItem['kind'];
    teamspaceId: string | null;
  },
) {
  const cur = qc.getQueryData<FavoriteItem[]>(qk.favorites) ?? [];
  const on = cur.some((f) => f.pageId === page.id);
  const next: FavoriteItem[] = on
    ? cur.filter((f) => f.pageId !== page.id)
    : [
        ...cur,
        {
          pageId: page.id,
          title: page.title,
          icon: page.icon,
          kind: page.kind ?? 'page',
          teamspaceId: page.teamspaceId,
          sortKey: generateKeyBetween(cur.at(-1)?.sortKey ?? null, null),
        },
      ];
  await setFavoritesOptimistic(qc, next);
  return !on;
}
