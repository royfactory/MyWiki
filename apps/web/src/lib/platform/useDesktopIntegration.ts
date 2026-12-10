import type { NotificationDto } from '@libro/shared';
import type { DesktopPageTarget } from '@libro/shared/desktop/bridge';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { markRead, useCachedUnreadCount } from '../../api/notifications';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { qk } from '../../api/keys';
import { useCommentsUi } from '../../features/comments/store';
import { LANGUAGE } from '../../i18n';
import {
  desktopBridge,
  desktopTargetPath,
  forgetNotified,
  notifiedIdsFor,
  syncDesktopLanguage,
} from './desktop';

/**
 * 앱 셸(AppShell)에서 한 번: 데스크톱 앱이면
 * - DESK-02 안 읽은 알림 수(qk.unread)를 독·작업 표시줄 뱃지로
 * - DESK-02 OS 알림 클릭(그 알림 읽음 처리), DESK-03 딥링크 → 그 페이지로 라우팅
 * 브라우저에서는 아무 일도 하지 않는다
 */
export function useDesktopIntegration() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const unread = useCachedUnreadCount();

  // UX-02 셸 메뉴 언어 = 웹 화면 언어(프로필 me.locale). 바꾸면 웹이 다시 불러와 여기서 다시 보낸다
  useEffect(() => syncDesktopLanguage(LANGUAGE), []);

  useEffect(() => {
    const d = desktopBridge();
    if (!d || unread === undefined) return;
    void d.setBadge({ unreadCount: Math.max(0, Math.floor(unread)) }).catch(() => {});
  }, [unread]);

  useEffect(() => {
    const d = desktopBridge();
    if (!d) return;
    const onClick = (t: DesktopPageTarget) => {
      if (t.threadId) useCommentsUi.getState().open(t.pageId, t.threadId);
      // OS 알림을 눌렀으면 그 알림을 읽음으로 (같은 페이지·스레드의 안 읽은 알림).
      // 알림함을 연 적이 없으면 목록 캐시가 비어 있다 → 이 창이 띄운 알림 id도 쓴다 (QA3)
      const same = (n: NotificationDto) =>
        !n.readAt && n.pageId === t.pageId && (n.threadId ?? null) === (t.threadId ?? null);
      const cached = (
        qc.getQueryData<InfiniteData<{ items: NotificationDto[] }>>(qk.notifications)?.pages ?? []
      )
        .flatMap((p) => p.items)
        .filter(same)
        .map((n) => n.id);
      const ids = [...new Set([...cached, ...notifiedIdsFor(t)])];
      if (ids.length) {
        forgetNotified(ids);
        void markRead(qc, { ids }).catch(() => {});
      }
      nav(desktopTargetPath(t));
    };
    const onLink = (l: { pageId: string }) => nav(desktopTargetPath({ pageId: l.pageId }));
    let offs: (() => void)[] = [];
    const subscribe = () => {
      offs = [d.onNotificationClick(onClick), d.onDeepLink(onLink)];
    };
    const unsubscribe = () => {
      for (const off of offs) off();
      offs = [];
    };
    /**
     * 셸은 이동이 시작되면 이 창의 구독을 지운다. 바깥 주소로의 이동을 셸이 막으면 페이지는 그대로인데
     * 구독만 사라져서, 다음 알림 클릭·딥링크 때 셸이 페이지를 새로 읽었다(QA3: 2회 탐색, refresh 토큰 교체).
     * 이동하려다 남아 있으면(beforeunload 1초 뒤에도 살아 있음)·bfcache에서 돌아오면 다시 알린다.
     * (포커스마다 다시 알리지는 않는다: 끄고 켜는 사이에 알림 클릭이 오면 오히려 새로 읽는다)
     */
    const resubscribe = () => {
      unsubscribe();
      subscribe();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onBeforeUnload = () => {
      clearTimeout(timer);
      timer = setTimeout(resubscribe, 1_000);
    };
    subscribe();
    window.addEventListener('beforeunload', onBeforeUnload);
    const onPageShow = (e: PageTransitionEvent) => e.persisted && resubscribe();
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pageshow', onPageShow);
      unsubscribe();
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
