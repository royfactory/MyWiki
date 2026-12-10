import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSession } from '../../api/client';
import { routes } from '../../app/routes';
import { useSession } from '../../stores/session';
import { useUi } from '../../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { orderTeamspaces } from '../tree/SidebarSections';
import { useTeamspaceDialogs } from './dialogs-store';

let calls: { url: string; init: RequestInit }[] = [];
const tsDto = (over: Record<string, unknown> = {}) => ({
  id: '0193b6a0-0000-7000-8000-000000000109',
  name: '품질관리',
  icon: null,
  description: null,
  visibility: 'open',
  memberRole: 'edit',
  nonmemberRole: 'view',
  archivedAt: null,
  createdAt: '2026-12-10T00:00:00Z',
  createdBy: null,
  myRole: 'owner',
  memberCount: 1,
  allowedActions: ['teamspace.manage', 'teamspace.archive', 'teamspace.create_root_page'],
  ...over,
});

describe('WS-02·03 팀스페이스', () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('min-width: 1024px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    useUi.setState({ sidebarCollapsed: false });
    useTeamspaceDialogs.setState({ dialog: null });
    setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
    useSession.setState({ status: 'authed', me: ME });
    calls = mockFetch((url, init) => {
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      if (url.endsWith('/teamspaces') && init.method === 'POST')
        return json({ teamspace: tsDto(), seq: 9 });
      if (url.includes('/teamspaces?archived=false'))
        return json({
          items: [
            tsDto({
              id: '0193b6a0-0000-7000-8000-000000000110',
              name: '디자인센터',
              myRole: null,
              allowedActions: ['teamspace.join_open'],
            }),
          ],
        });
      if (url.endsWith('/join')) return json({ teamspace: tsDto({ name: '디자인센터' }), seq: 10 });
      if (url.endsWith('/me/sidebar')) return json({ teamspaceOrder: [], hiddenTeamspaces: [] });
      if (url.endsWith('/teamspaces/0193b6a0-0000-7000-8000-000000000109')) return json(tsDto());
      if (
        url.endsWith('/teamspaces/0193b6a0-0000-7000-8000-000000000109/members') &&
        init.method !== 'POST'
      )
        return json({ items: [] });
      if (url.includes('/users?'))
        return json({
          items: [
            {
              id: '0193b6a0-0000-7000-8000-0000000000bb',
              name: '이디자',
              avatarUrl: '/api/v1/users/x/avatar?sig=1',
              email: 'lee@sae-a.test',
              department: '디자인팀',
              title: null,
            },
          ],
        });
      if (url.endsWith('/members') && init.method === 'POST')
        return json({
          items: [
            {
              subjectType: 'user',
              subjectId: '0193b6a0-0000-7000-8000-0000000000bb',
              role: 'member',
              name: '이디자',
              email: 'lee@sae-a.test',
              department: '디자인팀',
              avatarUrl: null,
              addedAt: '2026-12-10T00:00:00Z',
            },
          ],
          seq: 3,
        });
      if (url.endsWith('/rt/tickets'))
        return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
      return json({
        items: [],
        nextCursor: null,
        recentVisits: [],
        recentlyEdited: [],
        mentions: [],
        reviewsDue: [],
      });
    });
    globalThis.WebSocket = class {} as unknown as typeof WebSocket;
  });
  afterEach(() => {
    setSession(null);
    useSession.setState({ status: 'loading', me: null });
  });

  it('WS-02 만들기 대화상자: 이름·아이콘·비공개·기본 권한을 보낸다', async () => {
    renderRoutes(routes, '/');
    await userEvent.click(await screen.findByRole('button', { name: '팀스페이스 만들기' }));
    const dialog = await screen.findByRole('dialog', { name: '새 팀스페이스' });
    await userEvent.click(within(dialog).getByRole('button', { name: '팀스페이스 만들기' }));
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveAccessibleDescription(
      '이름을 입력해 주세요.',
    );
    await userEvent.type(within(dialog).getByRole('textbox', { name: '이름' }), '품질관리');
    await userEvent.click(within(dialog).getByRole('button', { name: '🧪' }));
    await userEvent.click(within(dialog).getByRole('switch', { name: '비공개 팀스페이스' }));
    await userEvent.selectOptions(
      within(dialog).getByRole('combobox', { name: '멤버 기본 권한' }),
      'full',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: '팀스페이스 만들기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = calls.find((c) => c.url.endsWith('/teamspaces') && c.init.method === 'POST')!;
    expect(JSON.parse(String(post.init.body))).toEqual({
      name: '품질관리',
      icon: '🧪',
      visibility: 'closed',
      memberRole: 'full',
      nonmemberRole: 'none',
    });
  });

  it('WS-02 공개 팀스페이스 둘러보기 → 참여', async () => {
    renderRoutes(routes, '/');
    await userEvent.click(await screen.findByRole('button', { name: '팀스페이스 둘러보기' }));
    const dialog = await screen.findByRole('dialog', { name: '팀스페이스 둘러보기' });
    await userEvent.click(await within(dialog).findByRole('button', { name: '참여' }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.url.endsWith('/teamspaces/0193b6a0-0000-7000-8000-000000000110/join')),
      ).toBe(true),
    );
  });

  it('WS-03·WS-04 멤버 추가: 사람·그룹 검색(GET /users?q=, /groups?q=) → 고르면 추가', async () => {
    renderRoutes(routes, '/');
    await screen.findByRole('navigation', { name: '사이드바' });
    act(() =>
      useTeamspaceDialogs.getState().open({
        kind: 'settings',
        teamspaceId: '0193b6a0-0000-7000-8000-000000000109',
        tab: 'members',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: '품질관리 설정' });
    await userEvent.type(within(dialog).getByRole('combobox', { name: '멤버 추가' }), '이');
    const option = await within(dialog).findByRole('option', { name: /이디자/ }, { timeout: 3000 });
    expect(calls.some((c) => c.url.includes('/users?q=%EC%9D%B4&limit=20'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/groups?q=%EC%9D%B4'))).toBe(true);
    await userEvent.click(option);
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: '멤버' })).toHaveTextContent('이디자'),
    );
  });

  it('WS-03 사이드바 순서·숨김(/me/sidebar)', () => {
    const [a, b] = BOOTSTRAP.teamspaces;
    const r = orderTeamspaces(BOOTSTRAP.teamspaces, [a!.id, b!.id], [b!.id]);
    expect(r.visible.map((x) => x.name)).toEqual(['생산관리']);
    expect(r.hidden.map((x) => x.name)).toEqual(['경영지원']);
  });
});
