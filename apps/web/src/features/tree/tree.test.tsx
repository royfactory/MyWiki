import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSession } from '../../api/client';
import { routes } from '../../app/routes';
import { useSession } from '../../stores/session';
import { useTreeStore } from '../../stores/tree';
import { useUi } from '../../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { useMoveConfirm } from './actions';

const TS = BOOTSTRAP.teamspaces[1]!; // 경영지원 (sortKey a0)
const pid = (n: number) => `0193b6a0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, title: string, extra: Record<string, unknown> = {}) => ({
  id: pid(n),
  parentId: null,
  teamspaceId: TS.id,
  title,
  icon: null,
  kind: 'page',
  sortKey: `a${n}`,
  hasChildren: false,
  inherit: true,
  locked: false,
  ...extra,
});

let calls: { url: string; init: RequestInit }[] = [];

/** jsdom의 드래그 이벤트는 clientY를 받지 않는다 → 직접 넣는다 */
function dragAt(
  el: HTMLElement,
  type: 'dragOver' | 'drop',
  dataTransfer: unknown,
  clientY: number,
) {
  const ev = createEvent[type](el, { dataTransfer });
  Object.defineProperty(ev, 'clientY', { value: clientY });
  fireEvent(el, ev);
}
const PREVIEW0 = {
  allowed: true,
  reason: null as string | null,
  gainedViewers: 0,
  lostViewers: 0,
  reasons: [] as string[],
  crossTeamspace: false,
  descendantCount: 0,
  hiddenDescendants: 0,
  approximate: false,
};
let preview = { ...PREVIEW0 };

function setup() {
  setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
  useSession.setState({ status: 'authed', me: ME });
  calls = mockFetch((url, init) => {
    if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
    if (url.includes(`/teamspaces/${TS.id}/tree`)) {
      if (url.includes(`parentId=${pid(1)}`))
        return json({ items: [item(11, '하위 문서', { parentId: pid(1) })], nextCursor: null });
      return json({
        items: [item(1, '회의록', { hasChildren: true }), item(2, '규정')],
        nextCursor: 'c2',
      });
    }
    if (url.includes('/move-preview')) return json(preview);
    if (url.endsWith('/pages') && init.method === 'POST')
      return json(
        { error: { code: 'PAGE_MOVE_HIDDEN_DESCENDANTS', message: '', details: { count: 2 } } },
        409,
      );
    if (url.includes('/move'))
      return json({
        treeItem: item(2, '규정', { sortKey: 'a0V' }),
        from: { parentId: null, teamspaceId: TS.id, ownerUserId: null },
        to: { parentId: null, teamspaceId: TS.id, ownerUserId: null },
        seq: 5,
      });
    if (url.endsWith('/me/favorites')) return json({ items: [] });
    if (url.endsWith('/me/sidebar')) return json({ teamspaceOrder: [], hiddenTeamspaces: [] });
    if (url.endsWith('/home'))
      return json({ recentVisits: [], recentlyEdited: [], mentions: [], reviewsDue: [] });
    if (init.method === 'POST' && url.endsWith('/rt/tickets'))
      return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
    return json({ items: [], nextCursor: null });
  });
  globalThis.WebSocket = class {} as unknown as typeof WebSocket;
}

describe('PAGE-03 사이드바 트리', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('min-width: 1024px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    useUi.setState({ sidebarCollapsed: false, sidebarWidth: 260 });
    useTreeStore.setState({ expanded: { [`ts:${TS.id}`]: true }, collapsedSections: {} });
    preview = { ...PREVIEW0 };
    setup();
  });
  afterEach(() => {
    setSession(null);
    useSession.setState({ status: 'loading', me: null });
  });

  it('PAGE-03 WAI-ARIA tree: 펼친 팀스페이스의 페이지를 지연 로딩하고 더 보기(200개씩)를 준다', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const doc = await within(tree).findByRole('treeitem', { name: '회의록' });
    expect(doc).toHaveAttribute('aria-level', '2');
    expect(doc).toHaveAttribute('aria-expanded', 'false');
    expect(within(tree).getByRole('treeitem', { name: '규정' })).not.toHaveAttribute(
      'aria-expanded',
    );
    expect(within(tree).getByRole('button', { name: '더 보기' })).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('limit=200'))).toBe(true);
  });

  it('PAGE-03 키보드: ↓ 다음 항목, → 펼치기(자식 불러옴), ← 접기, 펼침은 기억한다', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const doc = await within(tree).findByRole('treeitem', { name: '회의록' });
    act(() => doc.focus());
    fireEvent.keyDown(doc, { key: 'ArrowRight' });
    expect(await within(tree).findByRole('treeitem', { name: '하위 문서' })).toBeInTheDocument();
    expect(doc).toHaveAttribute('aria-expanded', 'true');
    expect(useTreeStore.getState().expanded[pid(1)]).toBe(true);
    fireEvent.keyDown(doc, { key: 'ArrowDown' });
    expect(within(tree).getByRole('treeitem', { name: '하위 문서' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(doc).toHaveFocus();
    fireEvent.keyDown(doc, { key: 'ArrowLeft' });
    expect(doc).toHaveAttribute('aria-expanded', 'false');
  });

  it('PAGE-03 IME 조합 중 키는 트리가 처리하지 않는다', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const doc = await within(tree).findByRole('treeitem', { name: '회의록' });
    act(() => doc.focus());
    fireEvent.keyDown(doc, { key: 'ArrowRight', isComposing: true });
    expect(doc).toHaveAttribute('aria-expanded', 'false');
  });

  it('PAGE-04 끌어서 위에 놓으면 미리보기 후 이동(낙관적, beforeId)', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const src = (await within(tree).findByRole('treeitem', { name: '규정' })).querySelector(
      '.tree-row',
    )!;
    const dst = within(tree)
      .getByRole('treeitem', { name: '회의록' })
      .querySelector('.tree-row') as HTMLElement;
    dst.getBoundingClientRect = () => ({
      top: 0,
      height: 30,
      bottom: 30,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const dt = {
      data: {} as Record<string, string>,
      types: [] as string[],
      setData(k: string, v: string) {
        this.data[k] = v;
        this.types.push(k);
      },
      getData(k: string) {
        return this.data[k];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(src, { dataTransfer: dt });
    dragAt(dst, 'dragOver', dt, 2);
    dragAt(dst, 'drop', dt, 2);
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith(`/pages/${pid(2)}/move`))).toBe(true),
    );
    const move = calls.find((c) => c.url.endsWith(`/pages/${pid(2)}/move`))!;
    expect(JSON.parse(String(move.init.body))).toEqual({ teamspaceId: TS.id, beforeId: pid(1) });
    expect(
      calls.some((c) => c.url.includes(`/pages/${pid(2)}/move-preview?teamspaceId=${TS.id}`)),
    ).toBe(true);
    const order = within(tree)
      .getAllByRole('treeitem')
      .map((e) => e.getAttribute('aria-label'));
    expect(order.indexOf('규정')).toBeLessThan(order.indexOf('회의록'));
  });

  it('PAGE-04 권한 범위가 바뀌는 이동은 확인창을 띄운다', async () => {
    preview = { ...preview, gainedViewers: 12, crossTeamspace: true };
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const src = (await within(tree).findByRole('treeitem', { name: '규정' })).querySelector(
      '.tree-row',
    )!;
    const dst = within(tree)
      .getByRole('treeitem', { name: '회의록' })
      .querySelector('.tree-row') as HTMLElement;
    dst.getBoundingClientRect = () => ({
      top: 0,
      height: 30,
      bottom: 30,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const dt = {
      data: {} as Record<string, string>,
      types: [] as string[],
      setData(k: string, v: string) {
        this.data[k] = v;
        this.types.push(k);
      },
      getData(k: string) {
        return this.data[k];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(src, { dataTransfer: dt });
    dragAt(dst, 'dragOver', dt, 15);
    dragAt(dst, 'drop', dt, 15);
    const dialog = await screen.findByRole('dialog', { name: '‘규정’ 옮기기' });
    expect(dialog).toHaveTextContent('12명이 새로 볼 수 있게 됩니다.');
    expect(dialog).toHaveTextContent('다른 팀스페이스로 옮겨집니다');
    expect(calls.some((c) => c.url.endsWith('/move'))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: '옮기기' }));
    await waitFor(() => expect(useMoveConfirm.getState().pending).toBeNull());
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/move'))!.init.body))).toEqual({
      parentId: pid(1),
    });
  });
  it('UX-03 트리마다 Tab으로 들어올 항목이 하나(roving tabindex 0)', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    await within(tree).findByRole('treeitem', { name: '회의록' });
    await waitFor(() =>
      expect(tree.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1),
    );
    expect(
      screen
        .getByRole('tree', { name: '개인 공간' })
        .querySelectorAll('[role="treeitem"][tabindex="0"]'),
    ).toHaveLength(1);
  });

  it('PAGE-03 Shift+F10(또는 메뉴 키)로 행 메뉴 → "안에 새 페이지"가 있다', async () => {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const doc = await within(tree).findByRole('treeitem', { name: '회의록' });
    act(() => doc.focus());
    fireEvent.keyDown(doc, { key: 'F10', shiftKey: true });
    const menu = await screen.findByRole('menu', { name: '페이지 메뉴' });
    expect(within(menu).getByRole('menuitem', { name: '안에 새 페이지' })).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    fireEvent.keyDown(doc, { key: 'ContextMenu' });
    expect(await screen.findByRole('menu', { name: '페이지 메뉴' })).toBeInTheDocument();
  });

  it('PAGE-04 볼 수 없는 하위가 있으면 옮기지 않고 안내(개수)', async () => {
    preview = { ...PREVIEW0, allowed: false, reason: 'hidden_descendants', hiddenDescendants: 3 };
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const src = (await within(tree).findByRole('treeitem', { name: '규정' })).querySelector(
      '.tree-row',
    )!;
    const dst = within(tree)
      .getByRole('treeitem', { name: '회의록' })
      .querySelector('.tree-row') as HTMLElement;
    dst.getBoundingClientRect = () => ({
      top: 0,
      height: 30,
      bottom: 30,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const dt = {
      data: {} as Record<string, string>,
      types: [] as string[],
      setData(k: string, v: string) {
        this.data[k] = v;
        this.types.push(k);
      },
      getData(k: string) {
        return this.data[k];
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(src, { dataTransfer: dt });
    dragAt(dst, 'dragOver', dt, 15);
    dragAt(dst, 'drop', dt, 15);
    expect(
      await screen.findByText(/볼 수 없는 하위 페이지 3개가 있어 옮길 수 없습니다/),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/move'))).toBe(false);
  });

  it('PAGE-04 서버 오류 PAGE_MOVE_HIDDEN_DESCENDANTS는 개수를 넣어 안내', async () => {
    const { errorText } = await import('../../i18n');
    expect(errorText({ code: 'PAGE_MOVE_HIDDEN_DESCENDANTS', details: { count: 2 } })).toBe(
      '볼 수 없는 하위 페이지 2개가 있어 옮길 수 없습니다.',
    );
  });

  it('03 §22 Ctrl+N: 보고 있는 팀스페이스(없으면 개인 공간)에 새 페이지', async () => {
    renderRoutes(routes, '/');
    await screen.findByRole('tree', { name: '팀스페이스' });
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true });
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith('/pages') && c.init.method === 'POST')).toBe(true),
    );
    expect(
      JSON.parse(String(calls.find((c) => c.url.endsWith('/pages'))!.init.body)),
    ).toMatchObject({ private: true });
  });

  it('PERM-03 제한된 페이지는 자물쇠 + 스크린리더 이름 "(제한된 페이지)", 공유받은 페이지 섹션에도 표시', async () => {
    const prev = globalThis.fetch;
    mockFetch((url, init) => {
      if (url.includes(`/teamspaces/${TS.id}/tree`))
        return json({
          items: [item(1, '인사 기록', { inherit: false }), item(2, '잠근 규정', { locked: true })],
          nextCursor: null,
        });
      if (url.includes('/shared-with-me'))
        return json({
          items: [
            { ...item(30, '공유받은 기밀', { inherit: false }), teamspaceName: null, owner: null },
          ],
          nextCursor: null,
        });
      return prev(url, init);
    });
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const restricted = await within(tree).findByRole('treeitem', {
      name: '인사 기록 (제한된 페이지)',
    });
    expect(within(restricted).getByText('(제한된 페이지)', { exact: false })).toHaveClass(
      'sr-only',
    );
    expect(
      within(tree).getByRole('treeitem', { name: '잠근 규정 (잠긴 페이지)' }),
    ).toBeInTheDocument();
    const shared = await screen.findByRole('tree', { name: '공유받은 페이지' });
    const sharedItem = within(shared).getByRole('treeitem', {
      name: '공유받은 기밀 (제한된 페이지)',
    });
    // 자물쇠 아이콘(장식)은 숨기고 글자로 알린다
    expect(sharedItem.querySelector('svg.lucide-lock')).toHaveAttribute('aria-hidden', 'true');
  });
});
