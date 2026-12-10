import {
  NotificationListResponse,
  NotificationSettings,
  ReadNotificationsResponse,
  UnreadCountResponse,
  type NotificationDto,
} from '@libro/shared';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// NOTI-01~03 알림함. 묶인 알림은 같은 id로 다시 온다(updatedAt 갱신) → id로 바꿔 끼우고 맨 위로

type Page = { items: NotificationDto[]; nextCursor: string | null; unreadCount: number };

export const useNotifications = (enabled = true) =>
  useInfiniteQuery({
    queryKey: qk.notifications,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '30' });
      if (pageParam) q.set('cursor', pageParam);
      return NotificationListResponse.parse(await api('GET', `/notifications?${q}`));
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 30_000,
  });

const fetchUnread = async () =>
  UnreadCountResponse.parse(await api('GET', '/notifications/unread-count')).count;

/** 안 읽은 수 (사이드바 배지·탭 제목). bootstrap 값으로 시작하고 이벤트·응답으로 맞춘다 */
export const useUnreadCount = (initial?: number) =>
  useQuery({
    queryKey: qk.unread,
    queryFn: fetchUnread,
    ...(initial !== undefined ? { initialData: initial } : {}),
    staleTime: 60_000,
  });

/**
 * 캐시만 읽는 구독(탭 제목·데스크톱 뱃지). 같은 키의 queryFn은 관찰자끼리 공유되므로 진짜 queryFn을 넘긴다
 * (QA2 N1: `() => 0`을 넘기면 무효화 후 다시 받을 때 그 함수가 쓰여 0이 됐다)
 */
export const useCachedUnreadCount = () =>
  useQuery({ queryKey: qk.unread, queryFn: fetchUnread, enabled: false, staleTime: 60_000 }).data;

export async function markRead(qc: QueryClient, target: { ids: string[] } | { all: true }) {
  const now = new Date().toISOString();
  const ids = 'ids' in target ? new Set(target.ids) : null;
  patchList(qc, (n) => (!n.readAt && (!ids || ids.has(n.id)) ? { ...n, readAt: now } : n));
  const res = ReadNotificationsResponse.parse(
    await api('POST', '/notifications/read', { body: target }),
  );
  qc.setQueryData(qk.unread, res.unreadCount);
  return res;
}

export function patchList(qc: QueryClient, fn: (n: NotificationDto) => NotificationDto) {
  qc.setQueryData<InfiniteData<Page, string | null>>(qk.notifications, (d) =>
    d ? { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map(fn) })) } : d,
  );
}

/**
 * 새 알림 또는 묶여서 갱신된 알림: 목록 맨 위로.
 * 처음 보는 안 읽은 알림이면 'new', 이미 센 알림이면 'same', 목록이 없어 알 수 없으면(묶인 알림) 'unknown'
 */
export function upsertNotification(
  qc: QueryClient,
  n: NotificationDto,
): 'new' | 'same' | 'unknown' {
  // 서버는 안 읽은 알림만 묶는다 → 묶인(updatedAt이 다른) 알림은 이미 센 것일 가능성이 크지만 목록 없이는 확신할 수 없다
  let result: 'new' | 'same' | 'unknown' = n.readAt
    ? 'same'
    : n.updatedAt === n.createdAt
      ? 'new'
      : 'unknown';
  qc.setQueryData<InfiniteData<Page, string | null>>(qk.notifications, (d) => {
    if (!d) return d;
    const existing = d.pages.flatMap((p) => p.items).find((x) => x.id === n.id);
    result = existing
      ? !n.readAt && !!existing.readAt
        ? 'new'
        : 'same'
      : n.readAt
        ? 'same'
        : 'new';
    const pages = d.pages.map((p) => ({ ...p, items: p.items.filter((x) => x.id !== n.id) }));
    pages[0] = { ...pages[0]!, items: [n, ...pages[0]!.items] };
    return { ...d, pages };
  });
  return result;
}

export const useNotificationSettings = () =>
  useQuery({
    queryKey: qk.notificationSettings,
    queryFn: async () => NotificationSettings.parse(await api('GET', '/me/notification-settings')),
  });
export const saveNotificationSettings = async (email: NotificationSettings['email']) =>
  NotificationSettings.parse(await api('PUT', '/me/notification-settings', { body: { email } }));
