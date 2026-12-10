import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSession } from '../api/client';
import { useTheme } from '../lib/theme';
import { useSession } from '../stores/session';
import { useUi } from '../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../test-utils';
import { routes } from './routes';

function authed() {
  setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
  useSession.setState({ status: 'authed', me: ME });
}

describe('앱 셸 (06 §4.1)', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('min-width'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    useUi.setState({ sidebarCollapsed: false, sidebarWidth: 260, rightPanel: null });
    mockFetch((url) => {
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      if (url.endsWith('/rt/tickets'))
        return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
      return json({});
    });
    globalThis.WebSocket = class {} as unknown as typeof WebSocket;
  });
  afterEach(() => {
    setSession(null);
    useSession.setState({ status: 'loading', me: null });
  });

  it('AUTH-01 로그인하지 않으면 로그인 화면으로', async () => {
    useSession.setState({ status: 'anon', me: null });
    const { router } = renderRoutes(routes, '/p/0193b6a0-0000-7000-8000-000000000201');
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    // AUTH-02 로그인 방법(GET /auth/config)을 받은 뒤 폼을 그린다
    expect(await screen.findByRole('textbox', { name: '이메일' })).toBeInTheDocument();
  });

  it('사이드바: 섹션, bootstrap 팀스페이스(보관 제외, sortKey 순) 트리, 즐겨찾기, 안 읽은 알림 수', async () => {
    authed();
    renderRoutes(routes, '/');
    const nav = await screen.findByRole('navigation', { name: '사이드바' });
    expect(await within(nav).findByRole('treeitem', { name: '주간 회의록' })).toBeInTheDocument();
    const ts = within(within(nav).getByRole('tree', { name: '팀스페이스' }))
      .getAllByRole('treeitem', { name: /./ })
      .map((a) => a.getAttribute('aria-label'));
    expect(ts).toEqual(['경영지원', '생산관리']);
    expect(within(nav).queryByText('옛 팀')).not.toBeInTheDocument();
    expect(within(nav).getByRole('treeitem', { name: '개인 공간' })).toBeInTheDocument();
    for (const name of ['홈', '템플릿', '휴지통'])
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /검색/ })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: /알림함/ })).toHaveTextContent(
      '안 읽은 알림 3개',
    );
    expect(within(nav).getByRole('link', { name: '홈' })).toHaveAttribute('aria-current', 'page');
    expect(
      await screen.findByRole('heading', { name: '김세아님, 안녕하세요' }),
    ).toBeInTheDocument();
  });

  it('Ctrl+\\ 로 사이드바를 접고 펼친다. IME 조합 중에는 무시', async () => {
    authed();
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true, isComposing: true });
    expect(screen.getByRole('navigation', { name: '사이드바' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: '사이드바' })).not.toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole('button', { name: '사이드바 펼치기' }));
    expect(screen.getByRole('navigation', { name: '사이드바' })).toBeInTheDocument();
  });

  it('Ctrl+Shift+L 다크 모드 전환', async () => {
    authed();
    useTheme.getState().setPref('light');
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    fireEvent.keyDown(window, { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('사이드바 폭: 키보드로 200~420 사이에서 조절하고 기억한다', async () => {
    authed();
    renderRoutes(routes, '/');
    const sep = await screen.findByRole('separator', { name: '사이드바 폭 조절' });
    act(() => sep.focus());
    await userEvent.keyboard('{ArrowRight}');
    expect(sep).toHaveAttribute('aria-valuenow', '276');
    await userEvent.keyboard('{End}');
    expect(sep).toHaveAttribute('aria-valuenow', '420');
    await userEvent.keyboard('{ArrowRight}');
    expect(sep).toHaveAttribute('aria-valuenow', '420');
    expect(JSON.parse(localStorage.getItem('libro.ui')!).state.sidebarWidth).toBe(420);
  });

  it('우측 패널을 열고 Esc로 닫는다', async () => {
    authed();
    renderRoutes(routes, '/');
    await userEvent.click(await screen.findByRole('button', { name: '정보 패널 열기' }));
    const panel = screen.getByRole('complementary', { name: '정보 패널' });
    await waitFor(() => expect(panel).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: '정보 패널' })).not.toBeInTheDocument();
  });

  it('UX-09 없는 경로는 404 화면(권한 없음과 같은 문구)', async () => {
    authed();
    renderRoutes(routes, '/nope/x');
    expect(
      await screen.findByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '홈으로' })).toBeInTheDocument();
  });
});

describe('로그인 화면', () => {
  it('AUTH-01 실패 사유를 구분하지 않는 한 문구, 성공하면 원래 가려던 곳으로', async () => {
    useSession.setState({ status: 'anon', me: null });
    let ok = false;
    mockFetch((url) => {
      if (url.endsWith('/auth/login'))
        return ok
          ? json({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME })
          : json({ error: { code: 'INVALID_CREDENTIALS', message: 'x' } }, 401);
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
    });
    globalThis.WebSocket = class {} as unknown as typeof WebSocket;
    const { router } = renderRoutes(routes, '/trash');
    await userEvent.type(
      await screen.findByRole('textbox', { name: '이메일' }),
      'admin@sae-a.test',
    );
    await userEvent.type(screen.getByLabelText('비밀번호'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이메일 또는 비밀번호가 올바르지 않습니다.',
    );
    ok = true;
    await userEvent.click(screen.getByRole('button', { name: '로그인' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/trash'));
    setSession(null);
  });
});

describe('UX-01 좁은 화면 사이드바 오버레이', () => {
  it('UX-03 오버레이는 모달: 안으로 포커스, Esc로 닫고 연 버튼으로 복귀', async () => {
    window.matchMedia = ((q: string) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    useUi.setState({ sidebarOverlayOpen: false, rightPanel: null });
    setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
    useSession.setState({ status: 'authed', me: ME });
    mockFetch((url) =>
      url.endsWith('/bootstrap')
        ? json(BOOTSTRAP)
        : json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503),
    );
    globalThis.WebSocket = class {} as unknown as typeof WebSocket;
    renderRoutes(routes, '/');
    const opener = await screen.findByRole('button', { name: '사이드바 펼치기' });
    opener.focus();
    await userEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: '사이드바' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '사이드바' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(opener).toHaveFocus());
    setSession(null);
  });
});
