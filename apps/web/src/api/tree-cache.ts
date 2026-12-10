import type {
  BacklinksResponse,
  FavoriteItem,
  PageDto,
  ResolvedPage,
  TreeItem,
  TreeItemEvent,
  TreeResponse,
} from '@libro/shared';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { qk } from './keys';

// 트리 캐시 조작 (이벤트·낙관적 이동이 같이 쓴다). 모두 멱등: 같은 것을 두 번 해도 결과가 같다.

type TreeData = InfiniteData<TreeResponse, string | null>;
const cmp = (a: TreeItem, b: TreeItem) =>
  a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1;

export const scopeOf = (it: { teamspaceId: string | null }) =>
  it.teamspaceId ? `ts:${it.teamspaceId}` : 'private';

function eachTree(
  qc: QueryClient,
  fn: (key: readonly unknown[], data: TreeData) => TreeData | undefined,
) {
  for (const [key, data] of qc.getQueriesData<TreeData>({ queryKey: qk.treeAll })) {
    if (!data) continue;
    const next = fn(key, data);
    if (next && next !== data) qc.setQueryData(key, next);
  }
}

/** 모든 트리 목록에서 id들을 뺀다 */
export function removeFromTrees(qc: QueryClient, ids: Iterable<string>) {
  const set = new Set(ids);
  eachTree(qc, (_k, d) => {
    if (!d.pages.some((p) => p.items.some((i) => set.has(i.id)))) return d;
    return {
      ...d,
      pages: d.pages.map((p) => ({ ...p, items: p.items.filter((i) => !set.has(i.id)) })),
    };
  });
}

/** 부모 목록(불러온 것만)에 넣거나 바꾼다. 다른 목록에 있던 같은 id는 뺀다(이동) */
export function upsertTreeItem(qc: QueryClient, item: TreeItemEvent | TreeItem) {
  const targetKey = qk.tree(scopeOf(item), item.parentId);
  let existing: TreeItem | undefined;
  eachTree(qc, (_k, d) => {
    for (const p of d.pages) for (const i of p.items) if (i.id === item.id) existing = i;
    return d;
  });
  const full: TreeItem = { hasChildren: existing?.hasChildren ?? false, ...item } as TreeItem;
  eachTree(qc, (key, d) => {
    const isTarget = JSON.stringify(key) === JSON.stringify(targetKey);
    const has = d.pages.some((p) => p.items.some((i) => i.id === item.id));
    if (!isTarget && !has) return d;
    if (!isTarget)
      return {
        ...d,
        pages: d.pages.map((p) => ({ ...p, items: p.items.filter((i) => i.id !== item.id) })),
      };
    // 목록 안: 지우고 정렬 순서대로 다시 넣는다. 여러 쪽이면 모두 첫 쪽으로 모은다(마지막 쪽 cursor는 그대로)
    const all = [...d.pages.flatMap((p) => p.items.filter((i) => i.id !== item.id)), full].sort(
      cmp,
    );
    return { ...d, pages: d.pages.map((p, i) => ({ ...p, items: i === 0 ? all : [] })) };
  });
  // 부모는 이제 자식이 있다
  if (item.parentId) patchTreeItem(qc, item.parentId, { hasChildren: true });
}

export function patchTreeItem(qc: QueryClient, id: string, changes: Partial<TreeItem>) {
  eachTree(qc, (_k, d) => {
    if (!d.pages.some((p) => p.items.some((i) => i.id === id))) return d;
    return {
      ...d,
      pages: d.pages.map((p) => ({
        ...p,
        items: p.items.map((i) => (i.id === id ? { ...i, ...changes } : i)),
      })),
    };
  });
}

export function findTreeItem(qc: QueryClient, id: string): TreeItem | undefined {
  let found: TreeItem | undefined;
  eachTree(qc, (_k, d) => {
    for (const p of d.pages) for (const i of p.items) if (i.id === id) found = i;
    return d;
  });
  return found;
}

/** 제목·아이콘 등 표시 값이 바뀌었을 때: 트리·즐겨찾기·페이지·홈에 같이 */
export function patchPageEverywhere(
  qc: QueryClient,
  pageId: string,
  changes: { title?: string; icon?: TreeItem['icon']; locked?: boolean },
) {
  const tree: Partial<TreeItem> = {};
  if (changes.title !== undefined) tree.title = changes.title;
  if (changes.icon !== undefined) tree.icon = changes.icon;
  if (changes.locked !== undefined) tree.locked = changes.locked;
  patchTreeItem(qc, pageId, tree);
  qc.setQueryData<FavoriteItem[]>(qk.favorites, (f) =>
    f?.map((x) =>
      x.pageId === pageId
        ? {
            ...x,
            ...(changes.title !== undefined ? { title: changes.title } : {}),
            ...(changes.icon !== undefined ? { icon: changes.icon } : {}),
          }
        : x,
    ),
  );
  // 이 페이지 자신 + 이동 경로에 이 페이지가 있는(하위) 열린 페이지들 (QA4 P2: 부모 제목이 자식 이동 경로에 바로)
  for (const [key, p] of qc.getQueriesData<PageDto>({ queryKey: qk.pageAll })) {
    if (!p || !p.breadcrumb || key.length !== 2) continue;
    const self = p.id === pageId;
    const inCrumb = p.breadcrumb.items.some((i) => !i.hidden && i.id === pageId);
    if (!self && !inCrumb) continue;
    const next = { ...p };
    if (self && changes.title !== undefined) next.title = changes.title;
    if (self && changes.icon !== undefined) next.icon = changes.icon;
    if (inCrumb)
      next.breadcrumb = {
        ...p.breadcrumb,
        items: p.breadcrumb.items.map((i) =>
          !i.hidden && i.id === pageId
            ? {
                ...i,
                ...(changes.title !== undefined ? { title: changes.title } : {}),
                ...(changes.icon !== undefined ? { icon: changes.icon } : {}),
              }
            : i,
        ),
      };
    qc.setQueryData<PageDto>(key, next);
  }
  // QA6 PAGE-02: 본문·댓글의 멘션·페이지 링크(pageRef 캐시 — usePageRef·resolve 배치·댓글 pageRefs 시드)와
  // 이 페이지를 언급한 곳 목록(열린 모든 backlinks 캐시의 그 항목)에도 제목·아이콘을 바로 (같은 값이면 그대로)
  if (changes.title === undefined && changes.icon === undefined) return;
  qc.setQueryData<ResolvedPage>(qk.pageRef(pageId.toLowerCase()), (r) =>
    r && r.state !== 'inaccessible'
      ? {
          ...r,
          ...(changes.title !== undefined ? { title: changes.title } : {}),
          ...(changes.icon !== undefined ? { icon: changes.icon } : {}),
        }
      : r,
  );
  const lower = pageId.toLowerCase();
  for (const [key, b] of qc.getQueriesData<BacklinksResponse>({ queryKey: ['backlinks'] })) {
    if (!b?.items.some((i) => i.page.id.toLowerCase() === lower)) continue;
    qc.setQueryData<BacklinksResponse>(key, {
      ...b,
      items: b.items.map((i) =>
        i.page.id.toLowerCase() === lower
          ? {
              ...i,
              page: {
                ...i.page,
                ...(changes.title !== undefined ? { title: changes.title } : {}),
                ...(changes.icon !== undefined ? { icon: changes.icon } : {}),
              },
            }
          : i,
      ),
    });
  }
}
