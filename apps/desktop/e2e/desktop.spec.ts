import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { BASE, startFixture } from './fixture-server.js';

// 셸 단독 E2E: 가짜 웹(fixture-server)을 로드해 보안 설정·브리지·알림·딥링크·새 창·창 크기 기억을 본다

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = '0193a1b2-0000-7000-8000-000000000001';
const T = '0193a1b2-0000-7000-8000-000000000002';

export type Hooks = {
  notificationTags(): string[];
  clickNotification(tag: string): boolean;
  openDeepLinkUrl(url: string): void;
  externalOpened(): string[];
  unreadCount(): number;
  badgeText(): string;
  windowUrls(): string[];
  language(): 'ko' | 'en' | null;
  menuLabels(): string[];
  listening(): { deepLink: boolean; notificationClick: boolean }[];
};

let web: Awaited<ReturnType<typeof startFixture>>;
let auth: Awaited<ReturnType<typeof startFixture>>;
let userData: string;

test.beforeAll(async () => {
  web = await startFixture();
  auth = await startFixture();
});
test.afterAll(async () => {
  await web.close();
  await auth.close();
});
test.afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

async function launch(
  extraArgs: string[] = [],
  keepUserData = false,
): Promise<{ app: ElectronApplication; page: Page }> {
  if (!keepUserData) userData = mkdtempSync(path.join(tmpdir(), 'libro-desktop-e2e-'));
  const app = await electron.launch({
    args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...extraArgs],
    env: {
      ...process.env,
      LIBRO_DESKTOP_E2E: '1',
      LIBRO_DESKTOP_USER_DATA: userData,
      LIBRO_WEB_ORIGIN: web.origin,
      LIBRO_DESKTOP_BASE_PATH: BASE,
      LIBRO_DESKTOP_AUTH_ORIGINS: auth.origin,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

export const hooks = <R>(app: ElectronApplication, fn: (h: Hooks) => R) =>
  app.evaluate((_e, src) => {
    const h = (globalThis as unknown as { __libroE2E: Hooks }).__libroE2E;
    return new Function('h', `return (${src})(h)`)(h);
  }, fn.toString()) as Promise<R>;
const hookCall = (app: ElectronApplication, name: keyof Hooks, arg: string) =>
  app.evaluate(
    (_e, [n, a]) =>
      (globalThis as unknown as { __libroE2E: Record<string, (x: string) => unknown> }).__libroE2E[
        n!
      ]!(a!),
    [name, arg] as const,
  );

test('DESK-01 브리지는 필요한 함수만 노출하고 Node·ipcRenderer는 보이지 않는다', async () => {
  const { app, page } = await launch();
  expect(page.url()).toBe(`${web.origin}${BASE}`);
  const keys = await page.evaluate(() => Object.keys(window.libroDesktop ?? {}).sort());
  expect(keys).toEqual(
    [
      'getInfo',
      'onDeepLink',
      'onNotificationClick',
      'openWindow',
      'setLanguage',
      'platform',
      'setBadge',
      'showNotification',
      'version',
    ].sort(),
  );
  expect(await page.evaluate(() => Object.isFrozen(window.libroDesktop))).toBe(true);
  for (const g of ['require', 'process', 'ipcRenderer', 'electron'])
    expect(await page.evaluate((n) => typeof (window as never)[n], g)).toBe('undefined');
  const prefs = await app.evaluate(({ BrowserWindow }) =>
    (
      BrowserWindow.getAllWindows()[0]!.webContents as unknown as {
        getLastWebPreferences(): Record<string, unknown>;
      }
    ).getLastWebPreferences(),
  );
  expect(prefs).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true });
  expect(await page.evaluate(() => window.libroDesktop!.getInfo())).toMatchObject({
    platform:
      process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
    notificationsSupported: true,
  });
  // 잘못된 인자·모르는 키는 main이 Zod로 거부한다
  await expect(
    page.evaluate(() => window.libroDesktop!.setBadge({ unreadCount: -1 })),
  ).rejects.toThrow(/INVALID_ARGS/);
  await expect(
    page.evaluate(() => window.libroDesktop!.openWindow({ url: 'https://evil.test' } as never)),
  ).rejects.toThrow(/INVALID_ARGS/);
  // DESK-02 뱃지
  await page.evaluate(() => window.libroDesktop!.setBadge({ unreadCount: 120 }));
  expect(await hooks(app, (h) => [h.unreadCount(), h.badgeText()])).toEqual([120, '99+']);
  await app.close();
});

test('DESK-01 앱 밖(다른 origin·base path 밖)은 창 안에서 열지 않고 기본 브라우저로, 로그인 origin에는 브리지가 없다', async () => {
  const { app, page } = await launch();
  await page.click('#ext');
  // 막힌 이동은 Playwright가 끝나기를 기다리므로 DOM에서 누른다
  await page.evaluate(() => document.getElementById('outbase')!.click());
  await page.evaluate(() => {
    location.href = 'https://example.com/nav';
  });
  await expect
    .poll(() => hooks(app, (h) => h.externalOpened()))
    .toEqual(['https://example.com/out', `${web.origin}/other`, 'https://example.com/nav']);
  expect(page.url()).toBe(`${web.origin}${BASE}`);
  // file: 등은 브라우저로도 넘기지 않는다
  await page.evaluate(() => window.open('file:///etc/passwd'));
  await page.waitForTimeout(200);
  expect(await hooks(app, (h) => h.externalOpened().length)).toBe(3);
  expect(await hooks(app, (h) => h.windowUrls().length)).toBe(1);
  // 로그인(SSO) origin은 창 안에서 열리지만 브리지가 없다
  await page.evaluate((u) => {
    location.href = u;
  }, `${auth.origin}${BASE}login`);
  await page.waitForURL(`${auth.origin}${BASE}login`);
  expect(await page.evaluate(() => typeof window.libroDesktop)).toBe('undefined');
  await app.close();
});

test('DESK-01 권한 요청은 기본 거부한다 (알림·위치·카메라)', async () => {
  const { app, page } = await launch();
  expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied');
  const geo = await page.evaluate(
    () =>
      new Promise<string>((r) =>
        navigator.geolocation.getCurrentPosition(
          () => r('granted'),
          (e) => r(`error:${e.code}`),
        ),
      ),
  );
  expect(geo).toBe('error:1');
  await app.close();
});

test('DESK-02 NOTI-04 알림을 누르면 해당 페이지로 이동하고, 창이 여럿이어도 한 번만 뜬다', async () => {
  const { app, page } = await launch();
  const show = (p: Page) =>
    p.evaluate(
      ([pid, tid]) =>
        window.libroDesktop!.showNotification({
          tag: `n:${pid}`,
          title: '김세아',
          body: '님이 댓글에서 회원님을 멘션했습니다',
          silent: true,
          target: { pageId: pid!, threadId: tid! },
        }),
      [P, T],
    );
  await show(page);
  await show(page);
  expect(await hooks(app, (h) => h.notificationTags())).toEqual([`n:${P}`]);
  expect(await hookCall(app, 'clickNotification', `n:${P}`)).toBe(true);
  // 웹이 구독 중이면 셸은 IPC로 넘기고 웹이 라우팅한다(새로 읽지 않는다)
  await page.waitForURL(`${web.origin}${BASE}p/${P}?thread=${T}`);
  expect(
    await page.evaluate(() => (window as unknown as { __events: { type: string }[] }).__events),
  ).toEqual([{ type: 'notification-click', t: { pageId: P, threadId: T, blockId: null } }]);
  await app.close();
});

test('DESK-02 웹이 구독하지 않으면 셸이 페이지 주소를 직접 연다', async () => {
  const { app, page } = await launch();
  await page.goto(`${web.origin}${BASE}?listen=0`);
  expect(await hooks(app, (h) => h.listening())).toEqual([
    { deepLink: false, notificationClick: false },
  ]);
  await page.evaluate(
    (pid) =>
      window.libroDesktop!.showNotification({
        tag: 'x',
        title: 't',
        body: '',
        target: { pageId: pid, blockId: 'blk_1' },
      }),
    P,
  );
  await hookCall(app, 'clickNotification', 'x');
  await page.waitForURL(`${web.origin}${BASE}p/${P}#b-blk_1`);
  await app.close();
});

test('DESK-03 딥링크: 꺼져 있을 때 열면 그 페이지로 시작, 켜진 뒤에는 웹이 라우팅, 틀린 링크는 무시', async () => {
  const { app, page } = await launch([`saealibro://p/${P}`]);
  await page.waitForURL(`${web.origin}${BASE}p/${P}`);
  await expect.poll(() => hooks(app, (h) => h.listening()[0]!.deepLink)).toBe(true);
  const other = '0193a1b2-0000-7000-8000-0000000000aa';
  await hookCall(app, 'openDeepLinkUrl', `saealibro://p/${other}`);
  await page.waitForURL(`${web.origin}${BASE}p/${other}?via=bridge`);
  for (const bad of [
    'saealibro://p/../../etc',
    `saealibro://x/${P}`,
    `saealibro://p/${P}?next=https://evil.test`,
  ])
    await hookCall(app, 'openDeepLinkUrl', bad);
  await page.waitForTimeout(200);
  expect(
    await page.evaluate(() => (window as unknown as { __events: unknown[] }).__events.length),
  ).toBe(1);
  expect(await hooks(app, (h) => h.windowUrls().length)).toBe(1);
  await app.close();
});

test('DESK-03 새 창: 앱 안 링크(target=_blank)·브리지 openWindow·메뉴, 같은 세션', async () => {
  const { app, page } = await launch();
  await page.evaluate(() => localStorage.setItem('libro-e2e', 'same-session'));
  const second = app.waitForEvent('window');
  await page.click('#newwin');
  const w2 = await second;
  await w2.waitForURL(`${web.origin}${BASE}p/0193a1b2-0000-7000-8000-0000000000ff`);
  // 새 창도 같은 보안 설정·브리지·세션
  expect(await w2.evaluate(() => typeof window.libroDesktop?.openWindow)).toBe('function');
  expect(await w2.evaluate(() => localStorage.getItem('libro-e2e'))).toBe('same-session');

  const third = app.waitForEvent('window');
  await page.evaluate((pid) => window.libroDesktop!.openWindow({ target: { pageId: pid } }), P);
  const w3 = await third;
  await w3.waitForURL(`${web.origin}${BASE}p/${P}`);

  // 메뉴 "이 페이지를 새 창에서 열기"는 포커스된 창의 페이지를 연다
  const fourth = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow, Menu }) => {
    const w = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().includes('/p/0193a1b2-0000-7000-8000-000000000001'),
    )!;
    w.focus();
    Menu.getApplicationMenu()!.getMenuItemById('page-in-new-window')!.click();
  });
  const w4 = await fourth;
  await w4.waitForURL(`${web.origin}${BASE}p/${P}`);
  expect((await hooks(app, (h) => h.windowUrls())).length).toBe(4);

  // 새 창도 앱 밖 이동은 브라우저로
  await w2.click('#ext');
  await expect
    .poll(() => hooks(app, (h) => h.externalOpened()))
    .toContain('https://example.com/out');
  await app.close();
});

test('DESK-01 창 크기·위치를 기억한다', async () => {
  const first = await launch();
  await first.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setBounds({ x: 40, y: 30, width: 1000, height: 640 });
  });
  await first.page.waitForTimeout(700);
  await first.app.close();
  const second = await launch([], true);
  const b = await second.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.getBounds(),
  );
  expect({ width: b.width, height: b.height }).toEqual({ width: 1000, height: 640 });
  await second.app.close();
});

test('UX-02 웹이 알려 준 언어로 메뉴를 다시 그리고, 다음 실행에도 그 언어로 시작한다', async () => {
  const first = await launch();
  expect(await hooks(first.app, (h) => h.language())).toBeNull();
  await expect(
    first.page.evaluate(() => window.libroDesktop!.setLanguage!({ language: 'ja' as never })),
  ).rejects.toThrow(/INVALID_ARGS/);
  await first.page.evaluate(() => window.libroDesktop!.setLanguage!({ language: 'en' }));
  expect(await hooks(first.app, (h) => h.menuLabels())).toEqual(
    process.platform === 'darwin'
      ? ['Sae-A Libro', 'File', 'Edit', 'View', 'Window', 'Help']
      : ['File', 'Edit', 'View', 'Window', 'Help'],
  );
  await first.page.evaluate(() => window.libroDesktop!.setLanguage!({ language: 'ko' }));
  expect((await hooks(first.app, (h) => h.menuLabels())).slice(-4)).toEqual([
    '편집',
    '보기',
    '창',
    '도움말',
  ]);
  await first.page.evaluate(() => window.libroDesktop!.setLanguage!({ language: 'en' }));
  await first.app.close();

  const second = await launch([], true);
  expect(await hooks(second.app, (h) => h.language())).toBe('en');
  expect(await hooks(second.app, (h) => h.menuLabels())).toContain('Edit');
  await second.app.close();
});
