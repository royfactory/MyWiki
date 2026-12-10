import type { DesktopPageTarget, LibroDesktopBridge } from '@libro/shared/desktop/bridge';
import type { NotificationDto } from '@libro/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockFetch } from '../../test-utils';
import { notifyDesktop } from './desktop';
import { useDesktopIntegration } from './useDesktopIntegration';

const P = '0193a1b2-0000-7000-8000-000000000001';
const N = '0193a1b2-0000-7000-8000-0000000000ab';

function bridge() {
  const clicks = new Set<(t: DesktopPageTarget) => void>();
  const log: string[] = [];
  const b = {
    version: '0.1.0',
    platform: 'linux',
    getInfo: vi.fn(),
    showNotification: vi.fn().mockResolvedValue(undefined),
    setBadge: vi.fn().mockResolvedValue(undefined),
    openWindow: vi.fn().mockResolvedValue(undefined),
    onNotificationClick: (cb: (t: DesktopPageTarget) => void) => {
      clicks.add(cb);
      log.push('click+');
      return () => {
        clicks.delete(cb);
        log.push('click-');
      };
    },
    onDeepLink: () => {
      log.push('link+');
      return () => log.push('link-');
    },
  } as unknown as LibroDesktopBridge;
  return { b, clicks, log };
}

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let routerRef: ReturnType<typeof createMemoryRouter> | null = null;
  const wrapper = ({ children }: { children: ReactNode }) => {
    routerRef ??= createMemoryRouter([{ path: '*', element: children }], { initialEntries: ['/'] });
    return (
      <QueryClientProvider client={qc}>
        <RouterProvider router={routerRef} />
      </QueryClientProvider>
    );
  };
  renderHook(() => useDesktopIntegration(), { wrapper });
  return { qc, router: () => routerRef! };
}

afterEach(() => {
  delete window.libroDesktop;
  vi.useRealTimers();
});

describe('DESK-02·03 데스크톱 연동 훅', () => {
  it('DESK-02 알림함을 연 적이 없어도 OS 알림을 누르면 그 알림을 읽음 처리하고 그 페이지로', async () => {
    const { b, clicks } = bridge();
    window.libroDesktop = b;
    const calls = mockFetch((url) =>
      url.endsWith('/notifications/read') ? json({ updated: 1, unreadCount: 0 }) : json({}),
    );
    const { router } = mount();
    const now = new Date().toISOString();
    notifyDesktop(
      {
        id: N,
        type: 'page_shared',
        accessible: true,
        pageId: P,
        threadId: null,
        readAt: null,
        createdAt: now,
        updatedAt: now,
        data: {},
      } as unknown as NotificationDto,
      { title: '공유', pageTitle: '대상' },
    );
    await waitFor(() => expect(clicks.size).toBe(1));
    act(() => [...clicks][0]!({ pageId: P, threadId: null, blockId: null }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith('/notifications/read'));
      expect(c && JSON.parse(String(c.init.body))).toEqual({ ids: [N] });
    });
    expect(router().state.location.pathname).toBe(`/p/${P}`);
  });

  it('DESK-01 바깥 이동을 셸이 막아 페이지가 남으면(beforeunload 뒤 1초) 구독을 다시 알린다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { b, log } = bridge();
    window.libroDesktop = b;
    mockFetch(() => json({}));
    mount();
    await waitFor(() => expect(log).toEqual(['click+', 'link+']));
    window.dispatchEvent(new Event('beforeunload'));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(log).toEqual(['click+', 'link+', 'click-', 'link-', 'click+', 'link+']);
  });
});
