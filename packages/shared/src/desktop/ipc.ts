// 데스크톱 브리지 상수 (04 §3.2, 06 §11.2). zod 없이 읽을 수 있게 따로 둔다 —
// sandbox preload 번들(apps/desktop)이 `@libro/shared/desktop/ipc`로 가져온다

/** 딥링크 스킴 (DESK-03). `saealibro://p/<pageId>` */
export const DESKTOP_DEEPLINK_SCHEME = 'saealibro';
/** 앱 ID (macOS 번들 ID, Windows AppUserModelID) */
export const DESKTOP_APP_ID = 'com.sae-a.libro';
/** 웹에 노출하는 전역 이름 (`window.libroDesktop`) */
export const DESKTOP_BRIDGE_NAME = 'libroDesktop';

/** IPC 채널 이름. preload와 main만 쓴다 (웹은 모른다) */
export const DESKTOP_IPC = {
  // 렌더러 → main (invoke)
  getInfo: 'libro:desktop:get-info',
  showNotification: 'libro:desktop:show-notification',
  setBadge: 'libro:desktop:set-badge',
  openWindow: 'libro:desktop:open-window',
  /** UX-02 셸 메뉴·대화상자 언어 */
  setLanguage: 'libro:desktop:set-language',
  /** 렌더러가 push 이벤트를 듣기 시작·그만둘 때 (main은 듣는 창에만 보내고, 아니면 주소를 직접 연다) */
  listen: 'libro:desktop:listen',
  // main → 렌더러 (push)
  onNotificationClick: 'libro:desktop:notification-click',
  onDeepLink: 'libro:desktop:deep-link',
} as const;

/** listen 채널로 구독을 알리는 push 이벤트 이름 */
export const DESKTOP_PUSH_EVENTS = ['deep-link', 'notification-click'] as const;
export type DesktopPushEvent = (typeof DESKTOP_PUSH_EVENTS)[number];
