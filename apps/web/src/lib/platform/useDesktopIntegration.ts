import type { NotificationDto } from '@libro/shared';
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { markRead } from '../../api/notifications';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { qk } from '../../api/keys';
import { useCommentsUi } from '../../features/comments/store';
import { desktopBridge, desktopTargetPath } from './desktop';

/**
 * 앱 셸(AppShell)에서 한 번: 데스크톱 앱이면
 * - DESK-02 안 읽은 알림 수(qk.unread)를 독·작업 표시줄 뱃지로
 * - DESK-02 OS 알림 클릭(그 알림 읽음 처리), DESK-03 딥링크 → 그 페이지로 라우팅
 * 브라우저에서는 아무 일도 하지 않는다
 */
export function useDesktopIntegration() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const unread = useQuery({ queryKey: qk.unread, enabled: false, queryFn: () => 0 }).data;

  useEffect(() => {
    const d = desktopBridge();
    if (!d || unread === undefined) return;
    void d.setBadge({ unreadCount: Math.max(0, Math.floor(unread)) }).catch(() => {});
  }, [unread]);

  useEffect(() => {
    const d = desktopBridge();
    if (!d) return;
    const offClick = d.onNotificationClick((t) => {
      if (t.threadId) useCommentsUi.getState().open(t.pageId, t.threadId);
      // OS 알림을 눌렀으면 그 알림을 읽음으로 (같은 페이지·스레드의 안 읽은 알림)
      const ids = (
        qc.getQueryData<InfiniteData<{ items: NotificationDto[] }>>(qk.notifications)?.pages ?? []
      )
        .flatMap((p) => p.items)
        .filter(
          (n) =>
            !n.readAt && n.pageId === t.pageId && (n.threadId ?? null) === (t.threadId ?? null),
        )
        .map((n) => n.id);
      if (ids.length) void markRead(qc, { ids }).catch(() => {});
      nav(desktopTargetPath(t));
    });
    const offLink = d.onDeepLink((l) => nav(desktopTargetPath({ pageId: l.pageId })));
    return () => {
      offClick();
      offLink();
    };
  }, [nav, qc]);

  // 로그아웃·셸을 떠나면 뱃지를 지운다
  useEffect(
    () => () => {
      void desktopBridge()
        ?.setBadge({ unreadCount: 0 })
        .catch(() => {});
    },
    [],
  );
}
