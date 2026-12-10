import type { NotificationDto } from '@libro/shared';
import {
  DESKTOP_BRIDGE_NAME,
  desktopDeepLinkUrl,
  desktopPagePath,
  type DesktopPageTargetInput,
  type DesktopShowNotificationInput,
  type LibroDesktopBridge,
} from '@libro/shared/desktop/bridge';
import { appPath } from '../basePath';

// 데스크톱 앱(apps/desktop) 연동 (04 §3.2, DESK-02·03, NOTI-04). window.libroDesktop이 있으면 데스크톱이다.
// 셸은 브리지 인자를 다시 검증한다. 여기서는 웹 값을 브리지 모양으로 바꾸기만 한다

declare global {
  interface Window {
    libroDesktop?: LibroDesktopBridge;
  }
}

/** 데스크톱 앱이면 브리지, 아니면 null */
export const desktopBridge = (): LibroDesktopBridge | null =>
  (typeof window !== 'undefined' &&
    (window as unknown as Record<string, LibroDesktopBridge | undefined>)[DESKTOP_BRIDGE_NAME]) ||
  null;

export const isDesktop = () => desktopBridge() !== null;

/** 셸이 넘긴 이동 대상 → 라우터 경로 ("/p/<id>?thread=…#b-…") */
export const desktopTargetPath = (t: DesktopPageTargetInput) => `/${desktopPagePath(t)}`;

/** 알림 → 이동 대상 (NotificationRow.open과 같은 규칙). 볼 수 없는 페이지면 null */
export function notificationTarget(n: NotificationDto): DesktopPageTargetInput | null {
  if (!n.accessible || !n.pageId) return null;
  const blockId =
    n.data.blockId && /^[A-Za-z0-9_-]{1,64}$/.test(n.data.blockId) ? n.data.blockId : null;
  return { pageId: n.pageId, threadId: n.threadId, blockId };
}

/** 이벤트 재전송(재연결)으로 오래된 알림이 다시 뜨지 않게: 이보다 오래된 알림은 OS 알림으로 띄우지 않는다 */
export const DESKTOP_NOTIFY_MAX_AGE_MS = 5 * 60_000;

/** OS 알림 인자. 제목은 알림 문구, 본문은 페이지 제목 */
export function desktopNotificationArgs(
  n: NotificationDto,
  text: { title: string; pageTitle: string },
  focused: boolean,
): DesktopShowNotificationInput {
  return {
    // 같은 알림이 묶여 갱신되면(updatedAt) 다시 띄운다. 창이 여럿이면 셸이 같은 tag를 한 번만 띄운다
    tag: `n:${n.id}:${n.updatedAt}`.slice(0, 100),
    title: text.title.slice(0, 200) || ' ',
    body: text.pageTitle.slice(0, 300),
    silent: focused,
    target: notificationTarget(n),
  };
}

/** NOTI-04 알림함 새 알림을 OS 알림으로 (데스크톱에서만). 실패해도 화면에는 영향이 없다 */
export function notifyDesktop(
  n: NotificationDto,
  text: { title: string; pageTitle: string },
  now = Date.now(),
): void {
  const d = desktopBridge();
  if (!d || n.readAt) return;
  if (now - Date.parse(n.updatedAt) > DESKTOP_NOTIFY_MAX_AGE_MS) return;
  const focused = typeof document !== 'undefined' && document.hasFocus();
  void d.showNotification(desktopNotificationArgs(n, text, focused)).catch(() => {});
}

/**
 * DESK-03 페이지를 새 창에서 (Ctrl/Cmd+Enter·메뉴). 데스크톱은 셸의 새 창, 브라우저는 새 탭
 */
export function openPageInNewWindow(pageId: string): void {
  const d = desktopBridge();
  if (d) void d.openWindow({ target: { pageId } }).catch(() => {});
  else window.open(appPath(`/p/${pageId}`), '_blank', 'noopener');
}

/** DESK-03 "데스크톱 앱에서 열기" 링크 (`saealibro://p/<id>`) */
export const desktopAppLink = desktopDeepLinkUrl;
