import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { setSession } from '../../api/client';
import { routes } from '../../app/routes';
import { useSession } from '../../stores/session';
import { markJustCreated } from '../tree/actions';
import { useCurrentPage, useTreeStore } from '../../stores/tree';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';

// 공동 편집 연결은 가짜: 만들어진 provider를 잡아 두고 동기화·상태 메시지를 흉내 낸다
type FakeWsp = {
  status: string;
  shouldConnect: boolean;
  connects: number;
  connect: () => Promise<void>;
  emit: (e: string, p: unknown) => void;
};
const providers: {
  config: Record<string, (...a: unknown[]) => unknown> & {
    document: Y.Doc;
    name: string;
    token: () => Promise<string>;
  };
  configuration: { websocketProvider: FakeWsp };
}[] = [];
vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProvider: class {
    awareness = {
      states: new Map(),
      meta: new Map(),
      setLocalStateField: () => {},
      on: () => {},
      off: () => {},
      getStates: () => new Map(),
      setLocalState: () => {},
      getLocalState: () => ({}),
      doc: new Y.Doc(),
      clientID: 1,
    };
    configuration: { websocketProvider: FakeWsp };
    constructor(public config: never) {
      const cfg = config as { onStatus?: (a: unknown) => void; onClose?: (a: unknown) => void };
      // 라이브러리처럼: close를 내면 끊김 상태를 알리고, connect는 다시 붙는다
      const wsp: FakeWsp = {
        status: 'connecting',
        shouldConnect: true,
        connects: 0,
        connect: async () => {
          wsp.connects += 1;
          wsp.status = 'connecting';
          cfg.onStatus?.({ status: 'connecting' });
        },
        emit: (e, payload) => {
          if (e !== 'close') return;
          wsp.status = 'disconnected';
          cfg.onStatus?.({ status: 'disconnected' });
          cfg.onClose?.(payload);
        },
      };
      this.configuration = { websocketProvider: wsp };
      providers.push(this as never);
    }
    on() {}
    off() {}
    disconnect() {}
    destroy() {}
  },
}));
// 이 기기의 로컬 문서(IndexedDB) 흉내: 이름별 Y 업데이트
const idbStore = new Map<string, Uint8Array>();
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    constructor(name: string, doc: Y.Doc) {
      const u = idbStore.get(name);
      if (u) Y.applyUpdate(doc, u);
      this.name = name;
    }
    name: string;
    whenSynced = Promise.resolve();
    destroy() {
      return Promise.resolve();
    }
    clearData() {
      idbStore.delete(this.name);
      return Promise.resolve();
    }
  },
}));

const PAGE = '0193b6a0-0000-7000-8000-000000000201';
const TS = BOOTSTRAP.teamspaces[0]!;
const pageDto = (over: Record<string, unknown> = {}) => ({
  id: PAGE,
  workspaceId: BOOTSTRAP.workspace.id,
  teamspaceId: TS.id,
  ownerUserId: null,
  parentId: null,
  kind: 'page',
  databaseId: null,
  title: '주간 회의록',
  icon: { type: 'emoji', value: '📝' },
  cover: null,
  fullWidth: false,
  smallText: false,
  font: 'default',
  inherit: true,
  locked: null,
  myRole: 'edit',
  allowedActions: ['page.read', 'page.edit', 'page.create_child', 'page.favorite'],
  readOnlyReason: null,
  createdAt: '2026-12-10T00:00:00Z',
  createdBy: null,
  updatedAt: '2026-12-10T00:00:00Z',
  updatedBy: null,
  breadcrumb: {
    root: { type: 'teamspace', id: TS.id, name: TS.name, icon: TS.icon },
    items: [{ hidden: false, id: PAGE, title: '주간 회의록', icon: null, kind: 'page' }],
  },
  contentJson: {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        attrs: { blockId: '01JF0000000000000000000001' },
        content: [{ type: 'text', text: '첫 화면 본문' }],
      },
    ],
  },
  docVersion: 3,
  verification: null,
  ...over,
});

let calls: { url: string; init: RequestInit }[] = [];
let ticketStatus = 200;
function setup(page: Record<string, unknown> | null) {
  setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
  useSession.setState({ status: 'authed', me: ME });
  calls = mockFetch((url) => {
    if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
    if (url.endsWith(`/pages/${PAGE}`))
      return page ? json(page) : json({ error: { code: 'PAGE_NOT_FOUND', message: '' } }, 404);
    if (url.endsWith('/collab/tickets') && ticketStatus !== 200)
      return json({ error: { code: 'PAGE_NOT_FOUND', message: '' } }, ticketStatus);
    if (url.endsWith('/collab/tickets'))
      return json({
        ticket: 'T',
        expiresAt: '2026-12-10T00:01:00Z',
        documentName: `page:${PAGE}`,
        readOnly: false,
      });
    if (url.endsWith('/visit')) return new Response(null, { status: 204 });
    if (url.endsWith('/me/favorites')) return json({ items: [] });
    if (url.endsWith('/me/sidebar')) return json({ teamspaceOrder: [], hiddenTeamspaces: [] });
    if (url.endsWith('/rt/tickets'))
      return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
    return json({ items: [], nextCursor: null });
  });
  globalThis.WebSocket = class {} as unknown as typeof WebSocket;
}

describe('페이지 화면', () => {
  beforeEach(() => {
    providers.length = 0;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('min-width: 1024px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
    document.elementFromPoint = () => null;
  });
  afterEach(() => {
    ticketStatus = 200;
    setSession(null);
    useSession.setState({ status: 'loading', me: null });
  });

  it('PAGE-02·NFR-01 contentJson으로 즉시 그리고(읽기 전용), 최근 방문을 남기고, 경로를 펼친다', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    expect(await screen.findByText('첫 화면 본문', {}, { timeout: 15000 })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '주간 회의록 본문' })).toHaveAttribute(
      'contenteditable',
      'false',
    );
    expect(screen.getByRole('textbox', { name: '페이지 제목' })).toHaveValue('주간 회의록');
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith(`/pages/${PAGE}/visit`))).toBe(true),
    );
    expect(useCurrentPage.getState().pageId).toBe(PAGE);
    expect(useTreeStore.getState().expanded[`ts:${TS.id}`]).toBe(true);
    // 06 §11.1 안 읽은 알림이 있으면 (N) 붙임
    expect(document.title).toBe('(3) 주간 회의록 - 세아리브로');
  }, 20_000);

  it('COL-01 collab: 문서 page:<id>, 티켓은 연결마다 함수로 새로 받는다 → 동기화되면 편집 가능', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    const p = providers.at(-1)!;
    expect(p.config.name).toBe(`page:${PAGE}`);
    expect(typeof p.config.token).toBe('function');
    await expect(p.config.token()).resolves.toBe('T');
    await expect(p.config.token()).resolves.toBe('T');
    expect(calls.filter((c) => c.url.endsWith('/collab/tickets'))).toHaveLength(2);
    // 서버 문서 내용을 Y.Doc에 넣고 동기화 완료
    const { jsonToYDoc } = await import('@libro/editor');
    const { YDOC_FIELDS } = await import('@libro/shared');
    const server = jsonToYDoc(
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '공동 편집 본문' }] }],
      },
      '주간 회의록',
    );
    Y.applyUpdate(p.config.document, Y.encodeStateAsUpdate(server));
    expect(p.config.document.getXmlFragment(YDOC_FIELDS.content).length).toBe(1);
    (p.config.onSynced as (a: unknown) => void)({ state: true });
    (p.config.onStatus as (a: unknown) => void)({ status: 'connected' });
    expect(await screen.findByText('공동 편집 본문')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: '주간 회의록 본문' })).toHaveAttribute(
        'contenteditable',
        'true',
      ),
    );
    expect(screen.getByText('저장됨')).toBeInTheDocument();
    // 제목 입력 → Y.Text title
    const title = screen.getByRole('textbox', { name: '페이지 제목' });
    await userEvent.type(title, ' 2');
    expect(p.config.document.getText('title').toString()).toBe('주간 회의록 2');
  });

  it('COL-07 perm 상태 메시지(readOnly)면 읽기 전용으로', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    const p = providers.at(-1)!;
    (p.config.onSynced as (a: unknown) => void)({ state: true });
    (p.config.onStatus as (a: unknown) => void)({ status: 'connected' });
    (p.config.onStateless as (a: unknown) => void)({
      payload: JSON.stringify({ type: 'perm', role: 'view', readOnly: true }),
    });
    expect(await screen.findByText('보기 권한만 있습니다.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '주간 회의록 본문' })).toHaveAttribute(
      'contenteditable',
      'false',
    );
  });

  it('PAGE-06 이동 경로: 4단계를 넘으면 가운데를 … 메뉴로 접고, 볼 수 없는 상위는 제목 없이 …', async () => {
    const items = [1, 2, 3, 4].map((n) => ({
      hidden: false,
      id: `0193b6a0-0000-7000-8000-00000000030${n}`,
      title: `상위${n}`,
      icon: null,
      kind: 'page',
    }));
    setup(
      pageDto({
        breadcrumb: {
          root: { type: 'teamspace', id: TS.id, name: TS.name, icon: null },
          items: [
            { hidden: true },
            ...items,
            { hidden: false, id: PAGE, title: '주간 회의록', icon: null, kind: 'page' },
          ],
        },
      }),
    );
    renderRoutes(routes, `/p/${PAGE}`);
    const nav = await screen.findByRole('navigation', { name: '이동 경로' });
    expect(within(nav).getByText(TS.name)).toBeInTheDocument();
    expect(within(nav).queryByText('상위2')).not.toBeInTheDocument();
    // 맨 앞은 볼 수 없는 상위 → 제목 없이 …, 스크린리더 문구만
    expect(within(nav).getByText('볼 수 없는 상위 페이지')).toHaveClass('sr-only');
    expect(within(nav).getByRole('link', { name: '상위4' })).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('button', { name: '이동 경로 모두 보기' }));
    const menu = await screen.findByRole('menu', { name: '이동 경로 모두 보기' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['상위1', '상위2', '상위3']);
    expect(within(nav).getByText('주간 회의록')).toHaveAttribute('aria-current', 'page');
  });

  it('COL-03 연결 직후 connected{readOnly}인데 이 기기 변경이 있으면 병합하지 않고 "내용 복사" 안내', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0), { timeout: 10000 });
    const p = providers.at(-1)!;
    // 이 기기에서 한 변경(원격·로컬 복원이 아닌 origin)
    p.config.document.getText('title').insert(0, 'x');
    (p.config.onStateless as (a: unknown) => void)({
      payload: JSON.stringify({ type: 'connected', role: 'view', readOnly: true }),
    });
    expect(
      await screen.findByText(/권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다/),
    ).toBeInTheDocument();
  });

  it('COL-06 doc.large 경고, doc.too_large면 편집 막고 안내', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    const p = providers.at(-1)!;
    (p.config.onStateless as (a: unknown) => void)({
      payload: JSON.stringify({ type: 'doc.large', bytes: 6e6, limit: 1e7 }),
    });
    expect(await screen.findByText(/문서가 커지고 있습니다/)).toBeInTheDocument();
    (p.config.onStateless as (a: unknown) => void)({
      payload: JSON.stringify({ type: 'doc.too_large', bytes: 1.1e7, limit: 1e7 }),
    });
    expect(await screen.findByText(/상한\(10MB\)을 넘어/)).toBeInTheDocument();
  });

  it('COL-07 인증 실패 forbidden이면 내용을 내리고 접근 불가 화면', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0), { timeout: 10000 });
    (providers.at(-1)!.config.onAuthenticationFailed as (a: unknown) => void)({
      reason: 'forbidden',
    });
    expect(
      await screen.findByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('첫 화면 본문')).not.toBeInTheDocument();
  });

  it.each([404, 403])(
    'M2 보안 L-3 collab 티켓이 %i이면 forbidden과 같게: 접근 불가 화면 + 로컬 보관 삭제',
    async (status) => {
      setup(pageDto());
      ticketStatus = status;
      renderRoutes(routes, `/p/${PAGE}`);
      await waitFor(() => expect(providers.length).toBeGreaterThan(0), { timeout: 10000 });
      await expect(providers.at(-1)!.config.token()).rejects.toBeTruthy();
      expect(
        await screen.findByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
      ).toBeInTheDocument();
    },
    20_000,
  );

  it('PERM-06 없거나 권한 없는 페이지는 같은 404 화면', async () => {
    setup(null);
    renderRoutes(routes, `/p/${PAGE}`);
    expect(
      await screen.findByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeInTheDocument();
  });

  it('PAGE-01 방금 만든 페이지는 서버 동기화 전에도 제목이 바로 편집 가능하고 포커스가 간다(QA B1)', async () => {
    setup(pageDto({ title: '', contentJson: { type: 'doc', content: [] } }));
    markJustCreated(PAGE);
    renderRoutes(routes, `/p/${PAGE}`);
    const title = await screen.findByRole('textbox', { name: '페이지 제목' });
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    // 아직 onSynced가 오지 않았다(연결 전)
    await waitFor(() => expect(title).not.toHaveAttribute('readonly'));
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAttribute('placeholder', '제목 없음');
    await userEvent.keyboard('새 계획');
    expect(providers.at(-1)!.config.document.getText('title').toString()).toBe('새 계획');
  });

  it('PAGE-01 방금 만든 페이지가 아니면 동기화 전 제목은 읽기 전용(서버 제목과 겹치지 않게)', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    const title = await screen.findByRole('textbox', { name: '페이지 제목' });
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    expect(title).toHaveAttribute('readonly');
    expect(title).not.toHaveFocus();
  });

  it('COL-03 브라우저 offline이면 heartbeat를 기다리지 않고 바로 "오프라인 — 변경 N개 대기", online이면 바로 다시 연결', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    const p = providers.at(-1)!;
    const wsp = p.configuration.websocketProvider;
    (p.config.onSynced as (a: unknown) => void)({ state: true });
    (p.config.onStatus as (a: unknown) => void)({ status: 'connected' });
    wsp.status = 'connected';
    expect(await screen.findByText('저장됨')).toBeInTheDocument();
    (p.config.onUnsyncedChanges as (a: unknown) => void)({ number: 2 });
    window.dispatchEvent(new Event('offline'));
    expect((await screen.findAllByText('오프라인 — 변경 2개 대기')).length).toBeGreaterThan(0);
    expect(wsp.status).toBe('disconnected');
    // 다시 시도하느라 connecting이 돼도 오프라인 표시는 그대로
    (p.config.onStatus as (a: unknown) => void)({ status: 'connecting' });
    expect(screen.getAllByText('오프라인 — 변경 2개 대기').length).toBeGreaterThan(0);
    window.dispatchEvent(new Event('online'));
    expect(wsp.connects).toBe(1);
    (p.config.onStatus as (a: unknown) => void)({ status: 'connected' });
    (p.config.onUnsyncedChanges as (a: unknown) => void)({ number: 0 });
    await waitFor(() => expect(screen.queryAllByText(/오프라인/)).toHaveLength(0));
    expect((await screen.findAllByText('저장됨')).length).toBeGreaterThan(0);
  });

  it('DESK-03 브라우저 페이지 메뉴에 "데스크톱 앱에서 열기"(saealibro:// 링크), 데스크톱 앱에서는 "새 창에서 열기"', async () => {
    setup(pageDto());
    renderRoutes(routes, `/p/${PAGE}`);
    await screen.findByText('첫 화면 본문', {}, { timeout: 15000 });
    await userEvent.click(await screen.findByRole('button', { name: '페이지 메뉴' }));
    expect(
      await screen.findByRole('menuitem', { name: '데스크톱 앱에서 열기' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '새 창에서 열기' })).not.toBeInTheDocument();
  });

  it('COL-03 오프라인 사이 볼 권한까지 잃어 페이지가 404여도, 이 기기의 저장 못 한 변경은 "권한이 바뀌어…" + 내용 복사', async () => {
    const { jsonToYDoc } = await import('@libro/editor');
    const local = jsonToYDoc(
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '오프라인 글' }] }],
      },
      '주간 회의록',
    );
    idbStore.set(`libro:${ME.id}:${PAGE}`, Y.encodeStateAsUpdate(local));
    localStorage.setItem(`libro.pending.${PAGE}`, String(Date.now()));
    setup(null);
    renderRoutes(routes, `/p/${PAGE}`);
    expect(
      await screen.findByText(
        /권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다/,
        {},
        { timeout: 10000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '내용 복사' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeInTheDocument();
    // 로컬 보관은 지운다(다시 열어도 병합되지 않게)
    expect(localStorage.getItem(`libro.pending.${PAGE}`)).toBeNull();
    expect(idbStore.size).toBe(0);
  });
});
