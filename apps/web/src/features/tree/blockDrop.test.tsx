import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '../../api/client';
import { routes } from '../../app/routes';
import { useActiveDoc, useBlockDrag } from '../../stores/blockDrag';
import { useSession } from '../../stores/session';
import { useTreeStore } from '../../stores/tree';
import { useUi } from '../../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';

const TS = BOOTSTRAP.teamspaces[1]!;
const SRC = '0193b6a0-0000-7000-8000-000000000999';
const pid = (n: number) => `0193b6a0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, title: string) => ({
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
});
const meta = (id: string, edit: boolean) => ({
  id,
  workspaceId: BOOTSTRAP.workspace.id,
  teamspaceId: TS.id,
  ownerUserId: null,
  parentId: null,
  kind: 'page',
  databaseId: null,
  title: 't',
  icon: null,
  cover: null,
  fullWidth: false,
  smallText: false,
  font: 'default',
  inherit: true,
  locked: null,
  myRole: edit ? 'edit' : 'view',
  allowedActions: edit ? ['page.read', 'page.edit'] : ['page.read'],
  readOnlyReason: edit ? null : 'role',
  createdAt: '2026-12-10T00:00:00Z',
  createdBy: null,
  updatedAt: '2026-12-10T00:00:00Z',
  updatedBy: null,
  breadcrumb: { root: { type: 'private' }, items: [] },
  contentJson: { type: 'doc', content: [] },
  docVersion: 1,
  verification: null,
});

let calls: { url: string; init: RequestInit }[] = [];
let moveStatus = 200;

function dragAt(el: HTMLElement, type: 'dragOver' | 'drop') {
  const ev = createEvent[type](el, { dataTransfer: { types: ['text/html'], dropEffect: '' } });
  Object.defineProperty(ev, 'clientY', { value: 10 });
  fireEvent(el, ev);
}

describe('BLK-06 블록을 사이드바 다른 페이지로', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('min-width: 1024px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    useUi.setState({ sidebarCollapsed: false });
    useTreeStore.setState({ expanded: { [`ts:${TS.id}`]: true }, collapsedSections: {} });
    setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
    useSession.setState({ status: 'authed', me: ME });
    moveStatus = 200;
    calls = mockFetch((url) => {
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      if (url.includes(`/teamspaces/${TS.id}/tree`))
        return json({ items: [item(1, '편집 가능'), item(2, '보기만')], nextCursor: null });
      if (url.endsWith(`/pages/${pid(1)}`)) return json(meta(pid(1), true));
      if (url.endsWith(`/pages/${pid(2)}`)) return json(meta(pid(2), false));
      if (url.endsWith('/blocks/move-to'))
        return moveStatus === 200
          ? json({ targetPageId: pid(1), moved: 2, sourceDocVersion: 4, targetDocVersion: 2 })
          : json({ error: { code: 'VALIDATION_FAILED', message: '' } }, 400);
      if (url.endsWith('/rt/tickets'))
        return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
      return json({
        items: [],
        nextCursor: null,
        teamspaceOrder: [],
        hiddenTeamspaces: [],
        recentVisits: [],
        recentlyEdited: [],
        mentions: [],
        reviewsDue: [],
      });
    });
    globalThis.WebSocket = class {} as unknown as typeof WebSocket;
  });
  afterEach(() => {
    useBlockDrag.setState({ active: null, targets: {} });
    useActiveDoc.setState({ pageId: null, waitSaved: null });
    setSession(null);
    useSession.setState({ status: 'loading', me: null });
  });

  async function rows() {
    renderRoutes(routes, '/');
    const tree = await screen.findByRole('tree', { name: '팀스페이스' });
    const ok = (await within(tree).findByRole('treeitem', { name: '편집 가능' })).querySelector(
      '.tree-row',
    ) as HTMLElement;
    const no = within(tree)
      .getByRole('treeitem', { name: '보기만' })
      .querySelector('.tree-row') as HTMLElement;
    return { ok, no };
  }

  it('BLK-06 대상 편집 권한이 있으면 원본 저장을 기다렸다가 move-to 호출', async () => {
    const { ok } = await rows();
    const waitSaved = vi.fn(() => Promise.resolve());
    useActiveDoc.setState({ pageId: SRC, waitSaved });
    act(() =>
      useBlockDrag.setState({
        active: {
          sourcePageId: SRC,
          blockIds: ['01JF0000000000000000000001', '01JF0000000000000000000002'],
        },
        targets: {},
      }),
    );
    dragAt(ok, 'dragOver');
    await waitFor(() => expect(useBlockDrag.getState().targets[pid(1)]).toBe('ok'));
    dragAt(ok, 'dragOver');
    dragAt(ok, 'drop');
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith(`/pages/${SRC}/blocks/move-to`))).toBe(true),
    );
    expect(waitSaved).toHaveBeenCalled();
    const body = JSON.parse(
      String(calls.find((c) => c.url.endsWith('/blocks/move-to'))!.init.body),
    );
    expect(body).toEqual({
      targetPageId: pid(1),
      blockIds: ['01JF0000000000000000000001', '01JF0000000000000000000002'],
    });
    expect(await screen.findByText("블록 2개를 '편집 가능'(으)로 옮겼습니다.")).toBeInTheDocument();
  });

  it('BLK-06 대상 편집 권한이 없으면 놓을 수 없음 표시, 호출하지 않는다', async () => {
    const { no } = await rows();
    act(() =>
      useBlockDrag.setState({
        active: { sourcePageId: SRC, blockIds: ['01JF0000000000000000000001'] },
        targets: {},
      }),
    );
    dragAt(no, 'dragOver');
    await waitFor(() => expect(useBlockDrag.getState().targets[pid(2)]).toBe('denied'));
    dragAt(no, 'dragOver');
    expect(no.className).toContain('cursor-no-drop');
    dragAt(no, 'drop');
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((c) => c.url.endsWith('/blocks/move-to'))).toBe(false);
  });

  it('BLK-06 서버가 400이면 안내 토스트', async () => {
    moveStatus = 400;
    const { ok } = await rows();
    act(() =>
      useBlockDrag.setState({
        active: { sourcePageId: SRC, blockIds: ['01JF0000000000000000000001'] },
        targets: { [pid(1)]: 'ok' },
      }),
    );
    dragAt(ok, 'dragOver');
    dragAt(ok, 'drop');
    expect(
      await screen.findByText('옮길 블록을 찾지 못했습니다. 잠시 뒤 다시 끌어 주세요.'),
    ).toBeInTheDocument();
  });
});
