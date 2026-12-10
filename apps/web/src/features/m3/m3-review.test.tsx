import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorText } from '../../i18n';
import { useSession } from '../../stores/session';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { HomePage } from '../home/HomePage';
import { CollabBanners } from '../pages/CollabBanners';
import type { CollabState } from '../pages/useCollab';
import { QuickSearch } from '../search/QuickSearch';
import { SearchPage } from '../search/SearchPage';
import { ShareDialogHost } from '../sharing/ShareDialog';
import { closeShare, openShare } from '../sharing/store';
import { blockTypeName } from '../versions/VersionsPanel';

// M3 디자인 검토 수정 (/tmp/libro-contracts/m3-design.md)
vi.setConfig({ testTimeout: 20_000 });

const PG = '0193b6a0-0000-7000-8000-000000000201';
const GRANT = '0193b6a0-0000-7000-8000-000000000d01';
const U2 = { id: '0193b6a0-0000-7000-8000-0000000000bb', name: '박민수', avatarUrl: null };
const summary = (id: string, title: string) => ({
  id,
  title,
  icon: null,
  kind: 'page',
  teamspace: null,
});
const STATE: CollabState = {
  status: 'connected',
  synced: true,
  localReady: true,
  unsynced: 0,
  readOnly: false,
  forbidden: false,
  large: false,
  tooLarge: false,
  tooManyConnections: false,
  unmerged: null,
  expiredLocal: null,
  peers: [],
  restored: null,
} as unknown as CollabState;

const withQc = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

beforeEach(() => useSession.setState({ status: 'authed', me: ME }));
afterEach(() => {
  closeShare();
  useSession.setState({ status: 'loading', me: null });
});

describe('M3 디자인 검토 High', () => {
  it('H1 내가 복원하면 "내가님이"가 아니라 본인 문장, 다른 사람은 서버가 준 이름·시각', () => {
    const { rerender } = withQc(
      <CollabBanners
        pageId={PG}
        editable
        onDismiss={() => {}}
        state={{
          ...STATE,
          restored: { versionId: null, actorId: ME.id, versionCreatedAt: '2026-12-09T01:00:00Z' },
        }}
      />,
    );
    expect(screen.getByText(/버전으로 복원했습니다$/)).not.toHaveTextContent('님이');
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <CollabBanners
          pageId={PG}
          editable
          onDismiss={() => {}}
          state={{
            ...STATE,
            restored: {
              versionId: null,
              actorId: U2.id,
              actorName: '박민수',
              versionCreatedAt: null,
            },
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('박민수님이 이전 버전으로 복원했습니다')).toBeInTheDocument();
  });

  it('H2 빠른 검색 선택 행 = 메뉴 공통 선택 표시(menu-selected), 경로는 text-secondary', async () => {
    mockFetch(() =>
      json({
        items: [
          { page: summary(PG, '주간 회의록'), path: [], titleMatches: [] },
          { page: summary(U2.id, '회의 규칙'), path: [], titleMatches: [] },
        ],
      }),
    );
    renderRoutes([{ path: '/', element: <QuickSearch open onOpenChange={() => {}} /> }]);
    const first = await screen.findByRole('option', { name: /주간 회의록/ });
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveClass('menu-selected');
    expect(first).not.toHaveClass('bg-muted');
    expect(screen.getByRole('option', { name: /회의 규칙/ })).not.toHaveClass('menu-selected');
  });

  it('H5·M7 공유: 고르면 "선택 취소"로 포커스, 부여를 지우면 토스트 + 되돌리기', async () => {
    const access = {
      pageId: PG,
      inherit: true,
      boundaryPageId: null,
      myRole: 'full',
      canShare: true,
      entries: [
        {
          subject: { type: 'user', id: U2.id, name: U2.name, avatarUrl: null, memberCount: null },
          role: 'edit',
          source: { type: 'direct', grantId: GRANT, copiedFromInherit: false },
        },
      ],
    };
    const calls = mockFetch((url, init) => {
      if (url.endsWith(`/grants/${GRANT}`) && init.method === 'DELETE')
        return json({ access: { ...access, entries: [] }, seq: 2 });
      if (url.endsWith(`/pages/${PG}/grants`) && init.method === 'POST')
        return json({ access, seq: 3 });
      if (url.endsWith(`/pages/${PG}/access`)) return json(access);
      if (url.endsWith(`/pages/${PG}`))
        return json({
          id: PG,
          workspaceId: BOOTSTRAP.workspace.id,
          teamspaceId: BOOTSTRAP.teamspaces[0]!.id,
          ownerUserId: null,
          parentId: null,
          kind: 'page',
          databaseId: null,
          title: '주간 회의록',
          icon: null,
          cover: null,
          fullWidth: false,
          smallText: false,
          font: 'default',
          inherit: true,
          locked: null,
          myRole: 'full',
          allowedActions: ['page.read', 'page.share'],
          readOnlyReason: null,
          createdAt: '2026-12-10T00:00:00Z',
          createdBy: null,
          updatedAt: '2026-12-10T00:00:00Z',
          updatedBy: null,
          breadcrumb: { root: { type: 'private' }, items: [] },
          contentJson: { type: 'doc', content: [] },
          docVersion: 1,
          verification: null,
        });
      if (url.includes('/users?'))
        return json({
          items: [
            {
              ...U2,
              id: ME.id,
              name: '이디자',
              email: 'lee@sae-a.test',
              department: null,
              title: null,
            },
          ],
        });
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      return json({ items: [] });
    });
    renderRoutes([{ path: '/', element: <ShareDialogHost /> }]);
    act(() => openShare(PG));
    const dlg = await screen.findByRole('dialog', { name: /공유/ });
    await userEvent.type(
      await within(dlg).findByRole('combobox', { name: '사람·그룹 검색' }),
      '이',
    );
    await userEvent.click(await within(dlg).findByRole('option', { name: /이디자/ }));
    await waitFor(() =>
      expect(within(dlg).getByRole('button', { name: '이디자 선택 취소' })).toHaveFocus(),
    );
    await userEvent.click(within(dlg).getByRole('button', { name: '박민수의 권한 삭제' }));
    expect(await screen.findByText('박민수의 권한을 없앴습니다')).toBeInTheDocument();
    // 토스트는 pointer-events-auto(Tailwind)라 실제로는 눌린다 — jsdom은 CSS가 없어 검사를 끈다
    await userEvent
      .setup({ pointerEventsCheck: 0 })
      .click(screen.getByRole('button', { name: '되돌리기' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith('/grants') && c.init.method === 'POST')).toBe(true),
    );
  });
});

describe('M3 디자인 검토 Medium·Low', () => {
  it('M4 홈 검토 기한: 지난 것은 "기한 지남", 곧 오는 것은 "곧 기한" 글자 배지', async () => {
    mockFetch((url) =>
      url.endsWith('/home')
        ? json({
            recentVisits: [],
            recentlyEdited: [],
            mentions: [],
            reviewsDue: [
              {
                page: summary(PG, '안전 규정'),
                expiresAt: '2026-12-01T00:00:00Z',
                status: 'expired',
              },
              {
                page: summary(U2.id, '휴가 규정'),
                expiresAt: '2026-12-20T00:00:00Z',
                status: 'due_soon',
              },
            ],
          })
        : json(BOOTSTRAP),
    );
    renderRoutes([{ path: '/', element: <HomePage /> }]);
    const expired = await screen.findByRole('link', { name: /안전 규정/ });
    expect(expired).toHaveTextContent('기한 지남');
    expect(screen.getByRole('link', { name: /휴가 규정/ })).toHaveTextContent('곧 기한');
  });

  it('M1·L2 검색: 다시 불러오는 중 흐리게 하지 않음, 검증 배지(VerificationBadge), totalApprox는 "약 N개"', async () => {
    mockFetch((url) =>
      url.endsWith('/search')
        ? json({
            items: [
              {
                page: summary(PG, '안전 규정'),
                path: [],
                titleMatches: [],
                snippets: [],
                verified: true,
                verification: {
                  verifiedAt: '2026-12-01T00:00:00Z',
                  verifiedBy: { id: U2.id, name: U2.name, avatarUrl: null },
                  expiresAt: '2027-06-01T00:00:00Z',
                  status: 'verified',
                  modifiedAfter: false,
                },
                updatedAt: '2026-12-10T00:00:00Z',
                updatedBy: null,
              },
            ],
            nextCursor: null,
            total: 12,
            totalApprox: true,
            titleOnlyApplied: false,
          })
        : json(BOOTSTRAP),
    );
    renderRoutes([{ path: '/', element: <SearchPage /> }], '/?q=규정');
    expect(await screen.findByText('결과 약 12개')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: '검색 결과' });
    expect(list.className).not.toContain('opacity');
    expect(within(list).getByText(/검증됨/)).toBeInTheDocument();
  });

  it('M10 비교 화면의 블록 종류는 i18n 이름, 모르는 종류는 "블록"', () => {
    expect(blockTypeName('image')).toBe('이미지');
    expect(blockTypeName('weird')).toBe('블록');
  });

  it('서버 계약: 429 Retry-After → 공통 문구 "N초 뒤"', () => {
    expect(errorText({ code: 'RATE_LIMITED', details: { retryAfter: 12 } })).toBe(
      '요청이 너무 많습니다. 12초 뒤 다시 시도해 주세요.',
    );
  });
});

describe('관리·M5 검토 추가', () => {
  it('알림: 볼 수 없게 된 공유 알림(data={})은 빈 괄호 없이', async () => {
    const { notificationText } = await import('../notifications/NotificationList');
    const n = {
      id: PG,
      type: 'shared',
      accessible: false,
      actors: [{ id: U2.id, name: '박민수', avatarUrl: null }],
      actorCount: 1,
      data: {},
    } as unknown as Parameters<typeof notificationText>[0];
    expect(notificationText(n)).toBe('박민수님이 페이지를 공유했습니다');
  });

  it('DB-06 홈·빠른 검색에서 DB 행은 "DB 이름 › 행 제목"', async () => {
    const row = {
      ...summary(PG, '3월 회의'),
      kind: 'row',
      database: { id: U2.id, title: '회의 기록', icon: null },
    };
    mockFetch((url) =>
      url.endsWith('/home')
        ? json({
            recentVisits: [{ page: row, visitedAt: '2026-12-10T00:00:00Z' }],
            recentlyEdited: [],
            mentions: [],
            reviewsDue: [],
          })
        : json(BOOTSTRAP),
    );
    renderRoutes([{ path: '/', element: <HomePage /> }]);
    expect(await screen.findByRole('link', { name: /회의 기록 › 3월 회의/ })).toBeInTheDocument();
  });
});
