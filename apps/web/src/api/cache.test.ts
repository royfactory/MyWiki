import type { FavoriteItem } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { applyEvent } from '../realtime/handlers';
import { qk } from './keys';
import { setFavoritesOptimistic } from './personal';
import { findTreeItem } from './tree-cache';
import { json, mockFetch } from '../test-utils';

const TS = '0193b6a0-0000-7000-8000-000000000101';
const id = (n: number) => `0193b6a0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const tree = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(n),
  parentId: null,
  teamspaceId: TS,
  title: `p${n}`,
  icon: null,
  kind: 'page' as const,
  sortKey: `a${n}`,
  hasChildren: false,
  inherit: true,
  locked: false,
  ...extra,
});
const ev = (type: string, data: unknown, seq = 1) => ({
  t: 'ev' as const,
  seq,
  type,
  ws: TS,
  at: '2026-12-10T00:00:00Z',
  data,
});
const list = (qc: QueryClient, parent: string | null) =>
  (
    qc
      .getQueryData<{ pages: { items: { id: string }[] }[] }>(qk.tree(`ts:${TS}`, parent))
      ?.pages.flatMap((p) => p.items) ?? []
  ).map((i) => i.id);

function seed() {
  const qc = new QueryClient();
  qc.setQueryData(qk.tree(`ts:${TS}`, null), {
    pages: [{ items: [tree(1, { hasChildren: true }), tree(3)], nextCursor: null }],
    pageParams: [null],
  });
  qc.setQueryData(qk.tree(`ts:${TS}`, id(1)), {
    pages: [{ items: [tree(11, { parentId: id(1) })], nextCursor: null }],
    pageParams: [null],
  });
  return qc;
}

describe('트리 캐시 · 이벤트 반영 (멱등)', () => {
  it('PAGE-01 page.created: 부모 목록에 정렬 순서로 넣고, 두 번 받아도 하나', () => {
    const qc = seed();
    const { hasChildren: _h, ...p2 } = tree(2);
    applyEvent(qc, ev('page.created', { page: p2 }));
    applyEvent(qc, ev('page.created', { page: p2 }));
    expect(list(qc, null)).toEqual([id(1), id(2), id(3)]);
  });

  it('PAGE-04 page.moved: 이전 목록에서 빼고 새 부모 아래로, 부모는 hasChildren', () => {
    const qc = seed();
    const { hasChildren: _h, ...moved } = tree(3, { parentId: id(1), sortKey: 'b0' });
    const data = {
      pageId: id(3),
      from: { parentId: null, teamspaceId: TS, ownerUserId: null },
      to: { parentId: id(1), teamspaceId: TS, ownerUserId: null },
      sortKey: 'b0',
      page: moved,
      descendantCount: 0,
    };
    applyEvent(qc, ev('page.moved', data));
    applyEvent(qc, ev('page.moved', data));
    expect(list(qc, null)).toEqual([id(1)]);
    expect(list(qc, id(1))).toEqual([id(11), id(3)]);
    expect(findTreeItem(qc, id(1))!.hasChildren).toBe(true);
  });

  it('PAGE-04 page.removed_from_tree: 이전 부모만 볼 수 있는 사람은 그 항목만 트리에서 뺀다(멱등)', () => {
    const qc = seed();
    const e = ev('page.removed_from_tree', {
      pageId: id(11),
      fromParentId: id(1),
      teamspaceId: TS,
    });
    applyEvent(qc, e);
    applyEvent(qc, e);
    expect(list(qc, id(1))).toEqual([]);
    expect(list(qc, null)).toEqual([id(1), id(3)]);
  });

  it('VER-04 page.trashed {rootId}: 루트를 트리에서 빼고(하위는 함께 안 보임) 즐겨찾기·페이지를 다시 받는다', () => {
    const qc = seed();
    qc.setQueryData<FavoriteItem[]>(qk.favorites, [
      { pageId: id(1), title: 'x', icon: null, kind: 'page', teamspaceId: TS, sortKey: 'a0' },
    ]);
    applyEvent(qc, ev('page.trashed', { rootId: id(1), parentId: null, teamspaceId: TS }));
    expect(list(qc, null)).toEqual([id(3)]);
    expect(qc.getQueryData(qk.favorites)).toEqual([]);
    expect(qc.getQueryState(qk.favorites)?.isInvalidated).toBe(true);
  });

  it('PAGE-02 page.updated 제목·아이콘이 트리·즐겨찾기에', () => {
    const qc = seed();
    qc.setQueryData<FavoriteItem[]>(qk.favorites, [
      { pageId: id(3), title: 'p3', icon: null, kind: 'page', teamspaceId: TS, sortKey: 'a0' },
    ]);
    applyEvent(
      qc,
      ev('page.updated', {
        pageId: id(3),
        changes: { title: '새 제목', icon: { type: 'emoji', value: '📌' } },
      }),
    );
    expect(findTreeItem(qc, id(3))).toMatchObject({
      title: '새 제목',
      icon: { type: 'emoji', value: '📌' },
    });
    expect(qc.getQueryData<FavoriteItem[]>(qk.favorites)![0]!.title).toBe('새 제목');
  });

  it('UX-06 즐겨찾기 낙관적 변경은 실패하면 되돌린다', async () => {
    const qc = new QueryClient();
    const before: FavoriteItem[] = [
      { pageId: id(1), title: 'a', icon: null, kind: 'page', teamspaceId: TS, sortKey: 'a0' },
    ];
    qc.setQueryData(qk.favorites, before);
    mockFetch(() => json({ error: { code: 'INTERNAL', message: '' } }, 500));
    await expect(setFavoritesOptimistic(qc, [])).rejects.toBeTruthy();
    expect(qc.getQueryData(qk.favorites)).toEqual(before);
  });
});

describe('PAGE-02 제목 변경 → 열린 하위 페이지 이동 경로 (QA4 P2)', () => {
  it('PAGE-02 부모 page.updated(title)는 그 부모를 이동 경로에 가진 열린 페이지의 breadcrumb도 바꾼다(두 번 받아도 같다)', () => {
    const qc = new QueryClient();
    const parent = id(901);
    const child = id(902);
    const crumb = (title: string) => ({
      root: { type: 'teamspace', id: TS, name: '팀', icon: null },
      items: [
        { hidden: false, id: parent, title, icon: null, kind: 'page' },
        { hidden: false, id: child, title: '자식', icon: null, kind: 'page' },
      ],
    });
    qc.setQueryData(qk.page(child), { id: child, title: '자식', breadcrumb: crumb('옛 부모') });
    qc.setQueryData(qk.pageInfo(child), { id: child });
    const e = ev('page.updated', { pageId: parent, changes: { title: '새 부모' } });
    applyEvent(qc, e);
    applyEvent(qc, e);
    const p = qc.getQueryData<{ title: string; breadcrumb: ReturnType<typeof crumb> }>(
      qk.page(child),
    )!;
    expect(p.breadcrumb.items.map((i) => i.title)).toEqual(['새 부모', '자식']);
    expect(p.title).toBe('자식');
    expect(qc.getQueryData(qk.pageInfo(child))).toEqual({ id: child });
  });
});
