import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
  type IpcMainInvokeEvent,
  type NativeImage,
} from 'electron';
import { z } from 'zod';
import {
  DESKTOP_APP_ID,
  DESKTOP_DEEPLINK_SCHEME,
  DESKTOP_IPC,
  DESKTOP_LIMITS,
  DesktopBadgeArgs,
  DesktopListenArgs,
  DesktopOpenWindowArgs,
  DesktopSetLanguageArgs,
  DesktopShowNotificationArgs,
  desktopPagePath,
  parseDesktopDeepLink,
  type DesktopDeepLink,
  type DesktopInfo,
  type DesktopPageTarget,
  type DesktopPlatform,
  type DesktopPushEvent,
} from '@libro/shared/desktop/bridge';
import { redactUrl, resolveConfig, type ConfigKey, type ShellConfig } from './config.js';
import { guardContents } from './contents-guard.js';
import { denyDevicePermission, denyDeviceSelection } from './devices.js';
import {
  createTranslator,
  parseStoredLanguage,
  resolveShellLanguage,
  serializeSettings,
  type ShellLanguage,
} from './i18n.js';
import { drawAppIcon, drawOverlayBadge, encodePng, type Raster } from './icons.js';
import { guarded, type SenderInfo } from './ipc-guard.js';
import {
  NotificationDedup,
  PushListeners,
  badgeText,
  cascadeBounds,
  deepLinkFromArgv,
  resetListenersOnDocumentChange,
} from './lifecycle.js';
import { buildMenuTemplate } from './menu.js';
import { isTrustedSender, pageIdFromAppUrl, type NavigationPolicy } from './navigation.js';
import { isPermissionAllowed } from './permissions.js';
import { startUpdater, type Updater } from './updater.js';
import { restoreWindowState, type WindowState } from './window-state.js';

// 세아리브로 데스크톱 셸 main 프로세스 (DESK-01~04, NOTI-04). 호스팅된 웹 앱을 로드하는 얇은 셸이다(04 §3.2).
// 세아위브 셸 구조를 옮기고, 트레이·자동 실행·방해금지는 뺐다. 여러 창(DESK-03)을 연다

declare const __LIBRO_BUILD_CONFIG__: Partial<Record<ConfigKey, string>>;

const E2E = process.env.LIBRO_DESKTOP_E2E === '1' && !app.isPackaged;
// E2E는 사용자 데이터를 건드리지 않게 따로 둔다
if (process.env.LIBRO_DESKTOP_USER_DATA && !app.isPackaged)
  app.setPath('userData', process.env.LIBRO_DESKTOP_USER_DATA);

/** userData/settings.json (기기별 셸 설정: 지금은 언어만). 없거나 깨졌으면 undefined */
function readSettingsFile(): unknown {
  try {
    return JSON.parse(readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

// 설정이 잘못된 설치 파일(웹 origin 없음, https 아님)은 시작하지 않는다 (DESK-01)
let config: ShellConfig;
try {
  config = resolveConfig({
    built: typeof __LIBRO_BUILD_CONFIG__ === 'undefined' ? {} : __LIBRO_BUILD_CONFIG__,
    env: process.env,
    packaged: app.isPackaged,
  });
} catch (err) {
  // ready 전이라 OS 언어를 모를 수 있다 → 저장한 셸 언어, 없으면 한국어 (UX-02)
  const t0 = createTranslator(resolveShellLanguage(parseStoredLanguage(readSettingsFile()), ''));
  dialog.showErrorBox(t0('app.name'), `${t0('dialog.configError')}\n${(err as Error).message}`);
  app.exit(1);
  throw err;
}
const policy: NavigationPolicy = {
  webOrigin: config.webOrigin,
  basePath: config.basePath,
  authOrigins: config.authOrigins,
};
const platform = (
  ['darwin', 'win32'].includes(process.platform) ? process.platform : 'linux'
) as DesktopPlatform;
const log = (msg: string, err?: unknown) => console.log(`[libro-desktop] ${msg}`, err ?? '');
const pageUrl = (t: Pick<DesktopPageTarget, 'pageId'> & Partial<DesktopPageTarget>) =>
  `${config.appUrl}${desktopPagePath(t)}`;

app.setAppUserModelId(DESKTOP_APP_ID); // Windows 알림·작업 표시줄 묶음

// ── 단일 인스턴스: 두 번째 실행은 딥링크만 넘기고 끝난다 ─────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  main();
}

function main() {
  // UX-02 웹이 setLanguage로 알려 준 마지막 언어(저장값). null이면 OS 언어를 따른다.
  // app.getLocale()은 ready 뒤에만 OS 언어를 돌려준다 → ready에서 다시 만든다
  let language: ShellLanguage | null = parseStoredLanguage(readSettingsFile());
  let t = createTranslator(resolveShellLanguage(language, ''));
  const windows = new Set<BrowserWindow>();
  let lastFocusedId: number | null = null;
  let unreadCount = 0;
  let updater: Updater | null = null;
  const listeners = new PushListeners();
  const dedup = new NotificationDedup();

  type OsNotification = Pick<Notification, 'on' | 'show' | 'close'> & EventEmitter;
  const notifications = new Map<string, { n: OsNotification; windowId: number | null }>();
  // 알림 서버가 없는 헤드리스 Linux(E2E)에서는 클릭만 흉내 낼 수 있는 대역을 쓴다
  const notificationsSupported = () => Notification.isSupported() || E2E;
  const createNotification = (o: Electron.NotificationConstructorOptions): OsNotification =>
    Notification.isSupported()
      ? new Notification(o)
      : (Object.assign(new EventEmitter(), { show() {}, close() {} }) as unknown as OsNotification);

  const externalOpened: string[] = [];
  /** 기본 브라우저로 연다. E2E에서는 실제로 열지 않고 기록만 한다 */
  const openExternal = (url: string) => {
    if (E2E) externalOpened.push(url);
    else void shell.openExternal(url);
  };

  // ── 저장 파일 ─────────────────────────────────────────
  const file = (name: string) => path.join(app.getPath('userData'), name);
  const readJson = (name: string): unknown => {
    try {
      return JSON.parse(readFileSync(file(name), 'utf8'));
    } catch {
      return undefined;
    }
  };
  const writeJson = (name: string, v: unknown) => {
    try {
      mkdirSync(app.getPath('userData'), { recursive: true });
      writeFileSync(`${file(name)}.tmp`, JSON.stringify(v, null, 2));
      renameSync(`${file(name)}.tmp`, file(name));
    } catch (err) {
      log(`${name} 저장 실패`, err);
    }
  };

  // ── 딥링크 등록 (DESK-03) ──────────────────────────────
  if (!E2E) {
    if (process.defaultApp && process.argv[1])
      app.setAsDefaultProtocolClient(DESKTOP_DEEPLINK_SCHEME, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    else app.setAsDefaultProtocolClient(DESKTOP_DEEPLINK_SCHEME);
  }
  /** ready 전에 온 딥링크(macOS open-url, 실행 인자) → 첫 창을 그 페이지로 연다 */
  let coldStartLink: DesktopDeepLink | null = deepLinkFromArgv(process.argv);
  const openDeepLink = (link: DesktopDeepLink | null) => {
    if (!link) return;
    if (!app.isReady()) {
      coldStartLink = link;
      return;
    }
    route({ pageId: link.pageId, blockId: null, threadId: null }, 'deep-link', link);
  };
  app.on('open-url', (e, url) => {
    e.preventDefault();
    openDeepLink(parseDesktopDeepLink(url));
  });
  app.on('second-instance', (_e, argv) => {
    const link = deepLinkFromArgv(argv);
    if (link) openDeepLink(link);
    else focusWindow(pickWindow());
  });

  // ── 창 (DESK-01, DESK-03) ─────────────────────────────
  const alive = (w: BrowserWindow | null | undefined): w is BrowserWindow =>
    !!w && !w.isDestroyed() && windows.has(w);
  const byWebContentsId = (id: number) =>
    [...windows].find((w) => !w.isDestroyed() && w.webContents.id === id) ?? null;

  /** 알림·딥링크를 받을 창: 지정한 창 → 포커스된 창 → 마지막으로 포커스된 창 → 아무 창 */
  function pickWindow(prefer?: BrowserWindow | null): BrowserWindow | null {
    if (alive(prefer)) return prefer;
    const focused = BrowserWindow.getFocusedWindow();
    if (alive(focused)) return focused;
    const last = [...windows].find((w) => !w.isDestroyed() && w.id === lastFocusedId);
    if (last) return last;
    return [...windows].find((w) => !w.isDestroyed()) ?? null;
  }
  function focusWindow(w: BrowserWindow | null) {
    if (!w) {
      if (app.isReady()) createWindow(config.appUrl);
      return;
    }
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  }

  /**
   * 페이지로 이동 (알림 클릭, 딥링크). 그 창의 웹이 이벤트를 듣고 있으면 넘겨서 웹이 라우팅하고(새로 읽지 않는다),
   * 아니면 셸이 페이지 주소를 직접 연다(로그인 전이면 웹이 로그인 후 그 페이지로 돌아온다)
   */
  function route(
    target: DesktopPageTarget,
    event: DesktopPushEvent,
    payload: unknown,
    prefer?: BrowserWindow | null,
  ) {
    const w = pickWindow(prefer);
    if (!w) {
      createWindow(pageUrl(target));
      return;
    }
    focusWindow(w);
    if (listeners.has(w.webContents.id, event))
      w.webContents.send(
        event === 'deep-link' ? DESKTOP_IPC.onDeepLink : DESKTOP_IPC.onNotificationClick,
        payload,
      );
    else void w.loadURL(pageUrl(target));
  }

  function saveWindowState(w: BrowserWindow) {
    if (w.isDestroyed()) return;
    const b = w.getNormalBounds();
    const s: WindowState = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: w.isMaximized(),
      fullScreen: w.isFullScreen(),
    };
    writeJson('window-state.json', s);
  }

  /**
   * 앱 창을 만든다. 첫 창은 저장한 크기·위치로, 다음 창은 opener 옆에 비켜 연다.
   * 모든 창은 같은 세션(기본 파티션)이라 로그인이 이어진다 (04 §3.2)
   */
  function createWindow(url: string, opener?: BrowserWindow | null): BrowserWindow | null {
    if (windows.size >= DESKTOP_LIMITS.maxWindows) {
      log(`창이 너무 많아 새 창을 열지 않음 (${windows.size})`);
      return null;
    }
    const displays = screen.getAllDisplays().map((d) => d.workArea);
    const first = windows.size === 0;
    const saved = restoreWindowState(readJson('window-state.json'), displays);
    const from = alive(opener) ? opener : pickWindow();
    const bounds = first
      ? {
          ...(saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
          width: saved.width,
          height: saved.height,
        }
      : cascadeBounds(
          from ? from.getNormalBounds() : null,
          from ? screen.getDisplayMatching(from.getBounds()).workArea : displays[0],
        );
    const w = new BrowserWindow({
      ...bounds,
      ...(bounds.width === undefined ? { width: saved.width, height: saved.height } : {}),
      minWidth: DESKTOP_LIMITS.windowMinWidth,
      minHeight: DESKTOP_LIMITS.windowMinHeight,
      show: false,
      title: t('app.name'),
      icon: platform === 'linux' ? image(drawAppIcon(256)) : undefined,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: true,
        additionalArguments: [
          `--libro-web-origin=${config.webOrigin}`,
          `--libro-base-path=${config.basePath}`,
          `--libro-version=${app.getVersion()}`,
          `--libro-platform=${platform}`,
        ],
      },
    });
    windows.add(w);
    const wcId = w.webContents.id;
    if (first && saved.maximized) w.maximize();
    if (first && saved.fullScreen) w.setFullScreen(true);
    w.once('ready-to-show', () => w.show());

    let saveTimer: NodeJS.Timeout | undefined;
    const saveSoon = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveWindowState(w), 500);
    };
    for (const ev of [
      'resize',
      'move',
      'maximize',
      'unmaximize',
      'enter-full-screen',
      'leave-full-screen',
    ] as const)
      w.on(ev as 'resize', saveSoon);
    w.on('focus', () => {
      lastFocusedId = w.id;
    });
    w.on('close', () => {
      clearTimeout(saveTimer);
      // 마지막으로 닫는 창의 크기·위치를 다음 실행에 쓴다
      saveWindowState(w);
    });
    w.on('closed', () => {
      windows.delete(w);
      listeners.reset(wcId);
      for (const v of notifications.values()) if (v.windowId === w.id) v.windowId = null;
    });

    // BLK-09 웹이 저장 안 된 변경으로 beforeunload를 막으면 Electron은 아무 말 없이 닫기·이동을 취소한다
    // → 셸이 확인 대화상자를 띄운다. preventDefault()는 "그래도 닫기"(beforeunload 무시)다
    w.webContents.on('will-prevent-unload', (e) => {
      if (E2E) {
        e.preventDefault();
        return;
      }
      const choice = dialog.showMessageBoxSync(w, {
        type: 'warning',
        message: t('unload.message'),
        detail: t('unload.detail'),
        buttons: [t('unload.leave'), t('unload.stay')],
        defaultId: 1,
        cancelId: 1,
      });
      if (choice === 0) e.preventDefault();
    });
    // 문서가 실제로 바뀌면(막힌 이동은 아님) push 구독을 지운다. 새 문서의 preload가 다시 알린다
    resetListenersOnDocumentChange(w.webContents, listeners);
    // 서버에 닿지 않으면 잠시 뒤 다시 읽는다 (5초 → 최대 30초)
    let retry = 0;
    w.webContents.on('did-fail-load', (_e, code, _desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 /* ERR_ABORTED */) return;
      const delay = Math.min(5_000 * 2 ** retry++, 30_000);
      log(`로드 실패 ${code} ${redactUrl(failedUrl)}, ${delay}ms 뒤 다시 시도`);
      setTimeout(() => {
        if (!w.isDestroyed())
          void w.loadURL(failedUrl.startsWith(config.appUrl) ? failedUrl : config.appUrl);
      }, delay);
    });
    w.webContents.on('did-navigate', () => {
      retry = 0;
    });
    applyBadgeTo(w);
    void w.loadURL(url);
    return w;
  }

  // ── 이동·새 창·권한 (DESK-01 보안, DESK-03 새 창) ─────────
  app.on('web-contents-created', (_e, contents) =>
    guardContents(contents, {
      policy,
      isAppWindow: (id) => byWebContentsId(id) !== null,
      openExternal,
      openAppWindow: (url, openerId) => {
        const w = createWindow(url, byWebContentsId(openerId));
        w?.focus();
      },
      log,
    }),
  );

  // ── 아이콘 ────────────────────────────────────────────
  function image(r1: Raster, r2?: Raster): NativeImage {
    const img = nativeImage.createFromBuffer(encodePng(r1, deflateSync), { scaleFactor: 1 });
    if (r2) img.addRepresentation({ scaleFactor: 2, buffer: encodePng(r2, deflateSync) });
    return img;
  }

  // ── 뱃지 (DESK-02): 안 읽은 알림 수 ────────────────────
  function applyBadgeTo(w: BrowserWindow) {
    if (platform !== 'win32' || w.isDestroyed()) return;
    const text = badgeText(unreadCount);
    w.setOverlayIcon(
      text ? image(drawOverlayBadge(text, 16), drawOverlayBadge(text, 32)) : null,
      text ? t('badge.unread', { count: text }) : '',
    );
  }
  function applyBadge() {
    const text = badgeText(unreadCount);
    if (platform === 'darwin') app.dock?.setBadge(text);
    else if (platform === 'linux') app.setBadgeCount(text ? unreadCount : 0);
    else for (const w of windows) applyBadgeTo(w);
  }

  // ── 알림 (DESK-02, NOTI-04) ───────────────────────────
  function showNotification(a: DesktopShowNotificationArgs, sender: BrowserWindow | null) {
    if (!notificationsSupported()) return;
    // 창마다 같은 notification.created를 받는다 → 같은 tag는 한 번만
    if (!dedup.admit(a.tag, Date.now())) return;
    notifications.get(a.tag)?.n.close();
    const n = createNotification({
      title: a.title,
      body: a.body,
      silent: a.silent,
      ...(platform === 'win32' ? { icon: image(drawAppIcon(64)) } : {}),
    });
    const entry = { n, windowId: sender?.id ?? null };
    notifications.set(a.tag, entry);
    const forget = () => {
      if (notifications.get(a.tag) === entry) notifications.delete(a.tag);
    };
    n.on('click', () => {
      forget();
      const w = [...windows].find((x) => x.id === entry.windowId) ?? null;
      if (a.target) route(a.target, 'notification-click', a.target, w);
      else focusWindow(pickWindow(w));
    });
    n.on('close', forget);
    n.show();
  }

  // ── UX-02 셸 언어 ─────────────────────────────────────
  function setLanguage(next: ShellLanguage) {
    if (next === language) return;
    language = next;
    writeJson('settings.json', serializeSettings(language));
    t = createTranslator(next);
    if (!app.isReady()) return; // ready에서 메뉴를 그린다
    applyAppMenu();
    applyBadge(); // Windows 뱃지 설명 글자
  }

  // ── 메뉴 ──────────────────────────────────────────────
  function applyAppMenu() {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate({
          platform: process.platform,
          version: app.getVersion(),
          devTools: !app.isPackaged,
          t,
          handlers: {
            newWindow: () => createWindow(config.appUrl, pickWindow())?.focus(),
            pageInNewWindow: () => {
              const from = pickWindow();
              const id = from ? pageIdFromAppUrl(from.webContents.getURL(), policy) : null;
              if (id) createWindow(pageUrl({ pageId: id }), from)?.focus();
            },
            back: () => pickWindow()?.webContents.navigationHistory.goBack(),
            forward: () => pickWindow()?.webContents.navigationHistory.goForward(),
            openInBrowser: () => {
              const cur = pickWindow()?.webContents.getURL() ?? '';
              const id = pageIdFromAppUrl(cur, policy);
              openExternal(id ? pageUrl({ pageId: id }) : config.appUrl);
            },
          },
        }),
      ),
    );
  }

  // ── DESK-04 업데이트 준비됨 → 다시 시작 안내 ───────────
  function promptRestart(info: { version: string }) {
    if (E2E) return;
    const parent = pickWindow();
    const opts: Electron.MessageBoxOptions = {
      type: 'info',
      title: t('update.title'),
      message: t('update.message', { version: info.version }),
      detail: t('update.detail'),
      buttons: [t('update.restart'), t('update.later')],
      defaultId: 0,
      cancelId: 1,
    };
    void (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)).then((r) => {
      if (r.response === 0) updater?.restartToUpdate();
    });
  }

  // ── 브리지 IPC: 웹 앱 최상위 프레임만, 인자는 Zod로 검증 ─────────
  const senderInfo = (e: IpcMainInvokeEvent): SenderInfo => {
    try {
      const f = e.senderFrame;
      return { senderFrame: f ? { url: f.url, isMainFrame: f.parent === null } : null };
    } catch {
      return { senderFrame: null }; // 프레임이 이미 사라졌다
    }
  };
  const trusted = (e: SenderInfo) => isTrustedSender(e.senderFrame, policy);
  const handle = <S extends z.ZodType>(
    channel: string,
    schema: S,
    fn: (a: z.output<S>, e: IpcMainInvokeEvent) => unknown,
  ) => {
    ipcMain.handle(channel, (e: IpcMainInvokeEvent, raw: unknown) => {
      // 셸이 만든 앱 창이 아닌 webContents는 받지 않는다
      if (!byWebContentsId(e.sender.id)) throw new Error('UNTRUSTED_SENDER');
      return guarded(schema, trusted, (a) => fn(a, e))(senderInfo(e), raw);
    });
  };
  const NoArgs = z.undefined();
  handle(DESKTOP_IPC.getInfo, NoArgs, (): DesktopInfo => ({
    version: app.getVersion(),
    platform,
    notificationsSupported: notificationsSupported(),
  }));
  handle(DESKTOP_IPC.showNotification, DesktopShowNotificationArgs, (a, e) => {
    showNotification(a, byWebContentsId(e.sender.id));
  });
  handle(DESKTOP_IPC.setBadge, DesktopBadgeArgs, (a) => {
    unreadCount = a.unreadCount;
    applyBadge();
  });
  handle(DESKTOP_IPC.openWindow, DesktopOpenWindowArgs, (a, e) => {
    createWindow(
      a.target ? pageUrl(a.target) : config.appUrl,
      byWebContentsId(e.sender.id),
    )?.focus();
  });
  handle(DESKTOP_IPC.setLanguage, DesktopSetLanguageArgs, (a) => {
    setLanguage(a.language);
  });
  handle(DESKTOP_IPC.listen, DesktopListenArgs, (a, e) => {
    listeners.set(e.sender.id, a.event, a.active);
  });

  // ── 시작 ──────────────────────────────────────────────
  app.on('window-all-closed', () => {
    if (platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (windows.size === 0 && app.isReady()) createWindow(config.appUrl);
  });

  void app.whenReady().then(() => {
    t = createTranslator(resolveShellLanguage(language, app.getLocale()));
    // 권한 요청은 기본 거부 (permissions.ts)
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) =>
      cb(isPermissionAllowed(permission, details.requestingUrl, policy)),
    );
    session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      isPermissionAllowed(permission, requestingOrigin, policy),
    );
    // Bluetooth·HID·Serial·USB 장치는 언제나 거부 (devices.ts)
    session.defaultSession.setDevicePermissionHandler(denyDevicePermission);
    denyDeviceSelection({ session: session.defaultSession });

    applyAppMenu();
    if (platform === 'darwin') app.dock?.setIcon(image(drawAppIcon(512)));

    const link = coldStartLink;
    coldStartLink = null;
    createWindow(link ? pageUrl({ pageId: link.pageId }) : config.appUrl);

    updater = startUpdater({
      feedUrl: config.updateFeed,
      packaged: app.isPackaged,
      platform: process.platform,
      onReady: promptRestart,
      log,
    });

    if (E2E) installE2EHooks();
  });

  // ── E2E 전용 (패키징하지 않은 실행 + LIBRO_DESKTOP_E2E=1일 때만) ─────────
  function installE2EHooks() {
    (globalThis as Record<string, unknown>).__libroE2E = {
      config,
      language: () => language,
      /** 지금 그려진 앱 메뉴 맨 위 항목 (UX-02) */
      menuLabels: () => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? [],
      unreadCount: () => unreadCount,
      badgeText: () => badgeText(unreadCount),
      notificationTags: () => [...notifications.keys()],
      /** OS 알림 클릭을 흉내 낸다 (헤드리스에는 알림 센터가 없다) */
      clickNotification: (tag: string) => {
        const v = notifications.get(tag);
        if (!v) return false;
        v.n.emit('click');
        return true;
      },
      openDeepLinkUrl: (url: string) => openDeepLink(parseDesktopDeepLink(url)),
      externalOpened: () => [...externalOpened],
      windowUrls: () =>
        [...windows].filter((w) => !w.isDestroyed()).map((w) => w.webContents.getURL()),
      listening: () =>
        [...windows].map((w) => ({
          deepLink: listeners.has(w.webContents.id, 'deep-link'),
          notificationClick: listeners.has(w.webContents.id, 'notification-click'),
        })),
    };
  }
}
