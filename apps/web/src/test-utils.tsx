import type { BootstrapResponse } from '@libro/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { TooltipProvider, ToastProvider } from '@libro/ui';

export const ME = {
  id: '0193b6a0-0000-7000-8000-0000000000aa',
  email: 'admin@sae-a.test',
  name: '김세아',
  nameEn: null,
  department: '생산관리팀',
  title: null,
  locale: 'ko' as const,
  timezone: 'Asia/Seoul',
  avatarUrl: null,
  role: 'admin' as const,
  workspaceId: '0193b6a0-0000-7000-8000-0000000000ff',
};

export const BOOTSTRAP: BootstrapResponse = {
  me: ME,
  workspace: {
    id: ME.workspaceId,
    name: '세아상역',
    slug: 'sae-a',
    settings: {
      teamspaceCreation: 'all',
      maxFileMb: 100,
      trashDays: 30,
      reviewMonths: 6,
      emailDefault: true,
      mailAllowedDomains: ['sae-a.com'],
    },
  },
  teamspaces: [
    {
      id: '0193b6a0-0000-7000-8000-000000000101',
      name: '생산관리',
      icon: '🏭',
      visibility: 'open',
      myRole: 'member',
      sortKey: 'a1',
      archived: false,
      hidden: false,
    },
    {
      id: '0193b6a0-0000-7000-8000-000000000102',
      name: '경영지원',
      icon: null,
      visibility: 'closed',
      myRole: 'owner',
      sortKey: 'a0',
      archived: false,
      hidden: false,
    },
    {
      id: '0193b6a0-0000-7000-8000-000000000103',
      name: '옛 팀',
      icon: null,
      visibility: 'open',
      myRole: 'member',
      sortKey: 'a2',
      archived: true,
      hidden: false,
    },
  ],
  favorites: [
    {
      pageId: '0193b6a0-0000-7000-8000-000000000201',
      title: '주간 회의록',
      icon: { type: 'emoji', value: '📝' },
      sortKey: 'a0',
    },
  ],
  unreadNotifications: 3,
  eventCursor: 100,
};

export function renderRoutes(
  routes: RouteObject[],
  path = '/',
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const ui = (children: ReactNode) => (
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider closeLabel="닫기" regionLabel="알림">
          {children}
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  return { ...render(ui(<RouterProvider router={router} />)), router, qc };
}

/** fetch 가짜: 경로별 응답 */
export function mockFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
