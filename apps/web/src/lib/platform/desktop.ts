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

/**
 * OS 알림으로 띄운 알림(id·페이지·스레드). 클릭 이벤트에는 알림 id가 없다 → 알림함을 연 적이 없어도
 * (목록 캐시가 비어도) 눌린 알림을 읽음 처리할 수 있게 기억해 둔다 (QA3 DESK-02)
 */
const notified = new Map<string, { pageId: string | null; threadId: string | null }>();
const NOTIFIED_MAX = 200;

/** 이 페이지·스레드로 띄운 OS 알림의 id */
export function notifiedIdsFor(t: { pageId: string; threadId?: string | null }): string[] {
  return [...notified]
    .filter(([, v]) => v.pageId === t.pageId && (v.threadId ?? null) === (t.threadId ?? null))
    .map(([id]) => id);
}
export const forgetNotified = (ids: string[]) => ids.forEach((id) => notified.delete(id));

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
  notified.delete(n.id);
  notified.set(n.id, { pageId: n.pageId, threadId: n.threadId });
  if (notified.size > NOTIFIED_MAX) notified.delete(notified.keys().next().value!);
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

/**
 * UX-02 셸 메뉴·대화상자를 지금 화면 언어로. 언어를 바꾸면 웹이 다시 불러오므로 앱을 시작할 때 한 번 보내면 된다.
 * setLanguage가 없는 이전 셸이면 부르지 않는다(OS 언어 유지)
 */
export function syncDesktopLanguage(language: 'ko' | 'en'): void {
  const d = desktopBridge();
  if (d?.setLanguage) void d.setLanguage({ language }).catch(() => {});
}

/** DESK-03 "데스크톱 앱에서 열기" 링크 (`saealibro://p/<id>`) */
export const desktopAppLink = desktopDeepLinkUrl;
