import { z } from 'zod';
import { DESKTOP_DEEPLINK_SCHEME, DESKTOP_PUSH_EVENTS } from './ipc.js';

export * from './ipc.js';

// 데스크톱 셸(apps/desktop) preload가 `window.libroDesktop`으로 노출하는 브리지 계약 (04 §3.2, DESK-01~04, NOTI-04).
// - 웹(apps/web/src/lib/platform)과 데스크톱(main·preload)이 이 파일만 같이 쓴다
// - 렌더러 → main 인자는 main이 여기 Zod 스키마로 다시 검증한다(렌더러를 믿지 않는다)
// - 범용 invoke(channel)은 없다. 아래 함수만 노출한다

/** 데스크톱 셸 수치. 값을 바꾸면 03 DESK 절도 함께 고친다 */
export const DESKTOP_LIMITS = {
  /** DESK-04 업데이트 확인 주기 (시작할 때 + 4시간마다) */ updateCheckIntervalMs: 4 * 60 * 60_000,
  /** DESK-02 뱃지에 숫자로 보여주는 최대값. 넘으면 "99+" */ badgeMaxCount: 99,
  /** DESK-01 창 최소 크기 */ windowMinWidth: 720,
  windowMinHeight: 480,
  /** DESK-03 한 번에 열 수 있는 창 수 (웹이 창을 끝없이 만들지 못하게) */ maxWindows: 20,
  /** 딥링크 URL 최대 길이 (그보다 길면 무시) */ deepLinkMaxLength: 256,
  /** DESK-02 같은 알림(tag)을 다시 띄우지 않는 시간. 창마다 이벤트를 받으므로 겹친다 */ notificationDedupMs: 60_000,
} as const;

/** 블록 ID (NotificationData.blockId와 같은 길이, URL 조각에 그대로 넣을 수 있는 글자만) */
const BlockId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

// ── 이동할 곳 (알림 클릭, 새 창, 딥링크) ─────────────────────

/** 페이지 위치. 경로는 desktopPagePath()로 만든다 (웹 라우트 /p/:pageId, 04 §5.1) */
export const DesktopPageTarget = z
  .object({
    pageId: z.uuid(),
    /** 본문 블록으로 스크롤 (`#b-<blockId>`) */
    blockId: BlockId.nullable().default(null),
    /** 댓글 스레드 열기 (`?thread=<id>`) */
    threadId: z.uuid().nullable().default(null),
  })
  .strict();
export type DesktopPageTarget = z.output<typeof DesktopPageTarget>;
export type DesktopPageTargetInput = z.input<typeof DesktopPageTarget>;

/** 앱 안 상대 경로(base path 뒤에 붙인다): `p/<id>?thread=<id>#b-<blockId>` */
export function desktopPagePath(t: DesktopPageTargetInput): string {
  const id = t.pageId.toLowerCase();
  return `p/${id}${t.threadId ? `?thread=${t.threadId.toLowerCase()}` : ''}${t.blockId ? `#b-${t.blockId}` : ''}`;
}

// ── DESK-02 알림 · 뱃지 ──────────────────────────────────

/**
 * showNotification 인자. 웹이 알림함 새 알림으로 제목·본문(i18n)을 만들어 넘긴다. 셸은 OS 알림만 띄우고,
 * 누르면 그 알림을 띄운 창(없으면 다른 창)을 앞으로 가져와 target으로 이동한다.
 * tag가 같으면 한 번만 띄운다(창마다 같은 이벤트를 받는다)
 */
export const DesktopShowNotificationArgs = z
  .object({
    tag: z.string().min(1).max(100),
    title: z.string().min(1).max(200),
    body: z.string().max(300),
    silent: z.boolean().default(false),
    target: DesktopPageTarget.nullable(),
  })
  .strict();
export type DesktopShowNotificationArgs = z.output<typeof DesktopShowNotificationArgs>;
export type DesktopShowNotificationInput = z.input<typeof DesktopShowNotificationArgs>;

/** 독·작업 표시줄 뱃지: 안 읽은 알림 수. 0이면 뱃지를 지운다 */
export const DesktopBadgeArgs = z.object({ unreadCount: z.int().min(0).max(1_000_000) }).strict();
export type DesktopBadgeArgs = z.infer<typeof DesktopBadgeArgs>;

// ── DESK-03 새 창 ─────────────────────────────────────────

/** 페이지를 새 창에서 연다. target이 null이면 시작 화면 */
export const DesktopOpenWindowArgs = z.object({ target: DesktopPageTarget.nullable() }).strict();
export type DesktopOpenWindowArgs = z.output<typeof DesktopOpenWindowArgs>;
export type DesktopOpenWindowInput = z.input<typeof DesktopOpenWindowArgs>;

export const DesktopListenArgs = z
  .object({ event: z.enum(DESKTOP_PUSH_EVENTS), active: z.boolean() })
  .strict();
export type DesktopListenArgs = z.infer<typeof DesktopListenArgs>;

// ── DESK-03 딥링크 ───────────────────────────────────────

export const DesktopDeepLink = z.object({ pageId: z.uuid() });
export type DesktopDeepLink = z.infer<typeof DesktopDeepLink>;

/** 딥링크 URL (웹의 "데스크톱 앱에서 열기"가 쓴다) */
export const desktopDeepLinkUrl = (pageId: string) =>
  `${DESKTOP_DEEPLINK_SCHEME}://p/${encodeURIComponent(pageId.toLowerCase())}`;

const DEEPLINK_BODY =
  /^p\/([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})\/?$/;

/**
 * `saealibro://p/<pageId>` → { pageId }. 모양이 다르면 null.
 * main(실행 인자·open-url)과 웹이 같은 함수를 쓴다. 인코딩된 문자·쿼리·조각(#)·남는 경로는 받지 않는다
 * (Windows는 끝에 `/`를 붙여 넘기기도 해서 끝 `/` 하나는 허용한다)
 */
export function parseDesktopDeepLink(raw: unknown): DesktopDeepLink | null {
  if (typeof raw !== 'string' || raw.length > DESKTOP_LIMITS.deepLinkMaxLength) return null;
  const prefix = `${DESKTOP_DEEPLINK_SCHEME}://`;
  if (raw.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const m = DEEPLINK_BODY.exec(raw.slice(prefix.length));
  if (!m) return null;
  const r = DesktopDeepLink.safeParse({ pageId: m[1]!.toLowerCase() });
  return r.success ? r.data : null;
}

// ── UX-02 셸 언어 ─────────────────────────────────────────

/** 셸 메뉴·대화상자 언어. 웹 화면 언어(프로필 me.locale, 자동이면 해석한 결과)와 같은 목록 */
export const DesktopLanguage = z.enum(['ko', 'en']);
export type DesktopLanguage = z.infer<typeof DesktopLanguage>;

/**
 * setLanguage 인자. 웹이 앱을 시작할 때(언어를 바꾸면 웹이 다시 불러오므로 그때도) 지금 화면 언어를 보낸다.
 * 셸은 메뉴를 다시 그리고 기기에 저장해 다음 실행부터 그 언어로 시작한다. 받기 전에는 OS 언어
 */
export const DesktopSetLanguageArgs = z.object({ language: DesktopLanguage }).strict();
export type DesktopSetLanguageArgs = z.infer<typeof DesktopSetLanguageArgs>;

// ── 브리지 ───────────────────────────────────────────────

export const DesktopPlatform = z.enum(['darwin', 'win32', 'linux']);
export type DesktopPlatform = z.infer<typeof DesktopPlatform>;

export const DesktopInfo = z.object({
  /** 셸 버전 (package.json) */
  version: z.string(),
  platform: DesktopPlatform,
  /** OS 알림을 띄울 수 있는지 (지원하지 않는 OS면 false) */
  notificationsSupported: z.boolean(),
});
export type DesktopInfo = z.infer<typeof DesktopInfo>;

/** 구독 해지 함수 */
export type DesktopUnsubscribe = () => void;

/** `window.libroDesktop` — 있으면 데스크톱 앱이다 (04 §3.2) */
export interface LibroDesktopBridge {
  /** 셸 버전. 동기로 읽는다 */
  readonly version: string;
  readonly platform: DesktopPlatform;
  getInfo(): Promise<DesktopInfo>;
  /** OS 알림 (DESK-02, NOTI-04). 누르면 onNotificationClick이 target과 함께 불린다 */
  showNotification(args: DesktopShowNotificationInput): Promise<void>;
  /** 독(macOS)·작업 표시줄(Windows) 뱃지 (DESK-02) */
  setBadge(args: DesktopBadgeArgs): Promise<void>;
  /** UX-02 셸 메뉴·대화상자 언어. 이 함수가 없는 이전 셸이면 웹은 부르지 않는다(OS 언어 유지) */
  setLanguage?(args: DesktopSetLanguageArgs): Promise<void>;
  /** 페이지를 새 창에서 연다 (DESK-03, Ctrl/Cmd+Enter·메뉴) */
  openWindow(args: DesktopOpenWindowInput): Promise<void>;
  /**
   * 알림 클릭 → 웹이 라우팅한다. 아무 창도 구독하지 않았으면 셸이 페이지 주소를 직접 연다
   */
  onNotificationClick(cb: (target: DesktopPageTarget) => void): DesktopUnsubscribe;
  /** 딥링크 `saealibro://p/<id>` → 웹이 라우팅한다. 구독하지 않았으면 셸이 주소를 직접 연다 */
  onDeepLink(cb: (link: DesktopDeepLink) => void): DesktopUnsubscribe;
}
