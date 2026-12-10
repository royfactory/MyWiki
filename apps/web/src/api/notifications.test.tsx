import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { json, mockFetch } from '../test-utils';
import { qk } from './keys';
import { useCachedUnreadCount, useUnreadCount } from './notifications';

describe('NOTI-01 안 읽은 수 캐시', () => {
  it('NOTI-01 사이드바(useUnreadCount)와 탭 제목(캐시 구독)이 같이 있어도 무효화하면 서버 수로 다시 받는다', async () => {
    mockFetch((url) =>
      url.includes('/notifications/unread-count') ? json({ count: 1 }) : json({}, 404),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    // 탭 제목 쪽이 나중에 마운트돼도 queryFn이 0으로 바뀌지 않아야 한다
    const { result } = renderHook(
      () => ({ sidebar: useUnreadCount(0).data, title: useCachedUnreadCount() }),
      { wrapper },
    );
    expect(result.current.sidebar).toBe(0);
    await act(() => qc.invalidateQueries({ queryKey: qk.unread }));
    await waitFor(() => expect(result.current.sidebar).toBe(1));
    expect(result.current.title).toBe(1);
  });
});
