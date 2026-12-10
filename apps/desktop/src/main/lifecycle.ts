import {
  DESKTOP_DEEPLINK_SCHEME,
  DESKTOP_LIMITS,
  parseDesktopDeepLink,
  type DesktopDeepLink,
  type DesktopPushEvent,
} from '@libro/shared/desktop/bridge';

// 실행 인자 딥링크, push 구독 상태, 알림 중복, 뱃지 글자, 업데이트 주기 (순수 로직, DESK-02·03·04)

/**
 * Windows·Linux는 딥링크를 실행 인자로 넘긴다(앱이 꺼져 있을 때, 두 번째 인스턴스).
 * 인자 중 스킴으로 시작하는 마지막 것을 쓴다
 */
export function deepLinkFromArgv(argv: readonly string[]): DesktopDeepLink | null {
  for (let i = argv.length - 1; i >= 0; i--) {
    const a = argv[i]!;
    if (a.toLowerCase().startsWith(`${DESKTOP_DEEPLINK_SCHEME}:`)) return parseDesktopDeepLink(a);
  }
  return null;
}

/**
 * 창(webContents)마다 웹이 push 이벤트를 듣는지 기록한다.
 * 듣는 창이면 IPC로 보내 웹이 라우팅하고(새로 읽지 않는다), 아니면 셸이 페이지 주소를 직접 연다
 * (이전 웹 빌드·로그인 화면·아직 로드 중). 페이지를 새로 읽으면 reset()
 */
export class PushListeners {
  private readonly map = new Map<number, Set<DesktopPushEvent>>();

  set(id: number, event: DesktopPushEvent, active: boolean): void {
    const s = this.map.get(id) ?? new Set<DesktopPushEvent>();
    if (active) s.add(event);
    else s.delete(event);
    if (s.size) this.map.set(id, s);
    else this.map.delete(id);
  }

  has(id: number, event: DesktopPushEvent): boolean {
    return this.map.get(id)?.has(event) ?? false;
  }

  reset(id: number): void {
    this.map.delete(id);
  }
}

/**
 * 창의 문서가 실제로 바뀌었을 때만 구독을 지운다.
 * did-start-navigation은 셸이 will-navigate에서 막을 이동(앱 밖 링크)에도 먼저 오므로 쓰지 않는다 —
 * 거기서 지우면 페이지는 그대로인데 구독만 사라져, 다음 알림 클릭에 셸이 페이지를 새로 읽는다.
 * did-navigate는 최상위 프레임의 문서 교체가 확정(commit)됐을 때만 온다(같은 문서 안 이동은 did-navigate-in-page).
 * 새 문서의 preload·웹은 commit 뒤에 구독을 알리므로 순서가 맞다
 */
export function resetListenersOnDocumentChange(
  contents: { id: number; on(event: 'did-navigate', l: () => void): unknown },
  listeners: Pick<PushListeners, 'reset'>,
): void {
  contents.on('did-navigate', () => listeners.reset(contents.id));
}

/** DESK-02 같은 tag 알림은 dedupMs 안에 한 번만 (창마다 같은 notification.created를 받는다) */
export class NotificationDedup {
  private readonly seen = new Map<string, number>();
  constructor(private readonly dedupMs: number = DESKTOP_LIMITS.notificationDedupMs) {}

  /** 처음이면 true (기록한다) */
  admit(tag: string, now: number): boolean {
    for (const [t, at] of this.seen) if (now - at >= this.dedupMs) this.seen.delete(t);
    if (this.seen.has(tag)) return false;
    this.seen.set(tag, now);
    return true;
  }
}

/** 독·작업 표시줄 뱃지 글자. 0이면 빈 문자열(뱃지 없음), 99를 넘으면 "99+" */
export function badgeText(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const n = Math.floor(count);
  return n > DESKTOP_LIMITS.badgeMaxCount ? `${DESKTOP_LIMITS.badgeMaxCount}+` : String(n);
}

/** DESK-03 새 창 위치: 기준 창에서 오른쪽 아래로 조금 비켜 연다 (작업 영역 밖이면 OS에 맡긴다) */
export function cascadeBounds(
  from: { x: number; y: number; width: number; height: number } | null,
  workArea: { x: number; y: number; width: number; height: number } | undefined,
  step = 28,
): { x?: number; y?: number; width?: number; height?: number } {
  if (!from) return {};
  const x = from.x + step;
  const y = from.y + step;
  if (
    workArea &&
    (x + Math.min(from.width, 200) > workArea.x + workArea.width ||
      y + 40 > workArea.y + workArea.height)
  )
    return { width: from.width, height: from.height };
  return { x, y, width: from.width, height: from.height };
}

/** DESK-04 시작할 때 한 번, 이후 intervalMs마다 check를 부른다. 멈추는 함수를 돌려준다 */
export function scheduleUpdateChecks(
  check: () => void,
  intervalMs: number,
  timers: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (h: unknown) => void;
  } = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  },
): () => void {
  check();
  const h = timers.setInterval(check, intervalMs);
  return () => timers.clearInterval(h);
}

/**
 * DESK-04 자동 업데이트를 켤지: 설치된 앱 + Windows·macOS(서명 검증이 되는 곳) + https 피드
 * (Linux는 배포 대상이 아니고 AppImage 업데이트는 서명을 확인하지 않는다)
 */
export function updatesEnabled(o: {
  packaged: boolean;
  platform: NodeJS.Platform;
  feedUrl: string | null;
}): boolean {
  if (!o.packaged || !o.feedUrl || !(o.platform === 'win32' || o.platform === 'darwin'))
    return false;
  try {
    return new URL(o.feedUrl).protocol === 'https:';
  } catch {
    return false;
  }
}
