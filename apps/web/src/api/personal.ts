import {
  FavoritesResponse,
  HomeResponse,
  RecentResponse,
  SidebarState,
  type FavoriteItem,
} from '@libro/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// PAGE-07 즐겨찾기·최근·홈, WS-03 사이드바 순서·숨김

export const useFavorites = () =>
  useQuery({
    queryKey: qk.favorites,
    queryFn: async () => FavoritesResponse.parse(await api('GET', '/me/favorites')).items,
    staleTime: 60_000,
  });

export async function putFavorites(pageIds: string[]) {
  return FavoritesResponse.parse(await api('PUT', '/me/favorites', { body: { pageIds } })).items;
}

/** UX-06 낙관적 즐겨찾기: 먼저 바꾸고 실패하면 되돌린다 */
export async function setFavoritesOptimistic(qc: QueryClient, next: FavoriteItem[]) {
  const prev = qc.getQueryData<FavoriteItem[]>(qk.favorites);
  qc.setQueryData(qk.favorites, next);
  try {
    const saved = await putFavorites(next.map((f) => f.pageId));
    qc.setQueryData(qk.favorites, saved);
  } catch (e) {
    qc.setQueryData(qk.favorites, prev);
    throw e;
  }
}

export const useRecent = () =>
  useQuery({
    queryKey: qk.recent,
    queryFn: async () => RecentResponse.parse(await api('GET', '/me/recent?limit=50')).items,
  });

export const useHome = () =>
  useQuery({
    queryKey: qk.home,
    queryFn: async () => HomeResponse.parse(await api('GET', '/home')),
    staleTime: 30_000,
  });

export const useSidebarState = () =>
  useQuery({
    queryKey: qk.sidebar,
    queryFn: async () => SidebarState.parse(await api('GET', '/me/sidebar')),
    staleTime: Infinity,
  });

export async function saveSidebarState(qc: QueryClient, next: SidebarState) {
  const prev = qc.getQueryData<SidebarState>(qk.sidebar);
  qc.setQueryData(qk.sidebar, next);
  try {
    qc.setQueryData(
      qk.sidebar,
      SidebarState.parse(await api('PUT', '/me/sidebar', { body: next })),
    );
  } catch (e) {
    qc.setQueryData(qk.sidebar, prev);
    throw e;
  }
}
