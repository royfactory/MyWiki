import { BootstrapResponse } from '@libro/shared';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { api, ApiError } from './client';
import { qk } from './keys';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

export { qk } from './keys';

export async function fetchBootstrap(): Promise<BootstrapResponse> {
  return BootstrapResponse.parse(await api('GET', '/bootstrap'));
}

/** GET /bootstrap (04 §9.3): 나, 워크스페이스, 팀스페이스, 즐겨찾기, 안 읽은 알림 수, 이벤트 커서 */
export const useBootstrap = () =>
  useQuery({ queryKey: qk.bootstrap, queryFn: fetchBootstrap, staleTime: Infinity });
