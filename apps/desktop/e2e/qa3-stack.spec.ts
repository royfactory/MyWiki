/* eslint-disable @typescript-eslint/no-explicit-any -- REST 응답은 테스트에서 느슨하게 읽는다 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  expect,
  request,
  test,
  type APIRequestContext,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

// QA 3차 — 데스크톱 셸 ↔ e2e 격리 스택 웹(5290, base /code/ports/5290/) (DESK-01~03, NOTI-04)
// 실행: LIBRO_QA3_STACK=1 LD_LIBRARY_PATH=/tmp/libro-gtk/usr/lib/aarch64-linux-gnu xvfb-run -a pnpm --filter @libro/desktop test:electron qa3-stack --output=/tmp/libro-qa3-desk
// e2e DB만 쓴다(사용자 개발 스택 5280 아님). 알림은 다른 사용자의 공유(권한 부여)로 만든다.
test.skip(!process.env.LIBRO_QA3_STACK, 'LIBRO_QA3_STACK=1 이고 e2e 스택(5290)이 떠 있을 때만');
test.describe.configure({ mode: 'serial', timeout: 120_000 });
/** 부분 실패는 여기에 모아 마지막 테스트에서 한꺼번에 실패시킨다(앞 실패로 앱이 다시 뜨지 않게) */
const issues: string[] = [];
const note = (ok: boolean, msg: string) => {
  if (!ok) {
    issues.push(msg);
    console.log('[ISSUE]', msg);
  }
};

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = process.env.LIBRO_E2E_BASE_URL ?? 'http://localhost:5290/code/ports/5290/';
if (/:(5280|4200)\b/.test(BASE_URL)) throw new Error('사용자 개발 스택 금지');
const ORIGIN = new URL(BASE_URL).origin;
const BASE_PATH = new URL(BASE_URL).pathname;
const PASSWORD = process.env.LIBRO_SEED_PASSWORD ?? 'libro-dev-1234';
const ME = 'jung.hyejin'; // 정혜진 — 앱 사용자
const OTHER = 'lim.junho'; // 임준호 — 공유하는 사람
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const psql = (sql: string) =>
  execFileSync(
    'docker',
    ['exec', 'sae-a-libro-e2e-pg', 'psql', '-U', 'libro', '-d', 'libro', '-At', '-c', sql],
    { encoding: 'utf8' },
  ).trim();

type Api = {
  ctx: APIRequestContext;
  token: string;
  userId: string;
  call: (m: string, p: string, b?: unknown) => Promise<{ status: number; body: any }>;
};
async function api(handle: string): Promise<Api> {
  execFileSync('docker', [
    'exec',
    'sae-a-libro-e2e-redis',
    'sh',
    '-c',
    "redis-cli --scan --pattern 'rl:login-ip:*' | xargs -r redis-cli DEL",
  ]);
  const ctx = await request.newContext({ extraHTTPHeaders: { origin: ORIGIN } });
  const r = await ctx.post(`${BASE_URL}api/v1/auth/login`, {
    data: { email: `${handle}@sae-a.test`, password: PASSWORD },
  });
  expect(r.status(), await r.text()).toBe(200);
  const j = await r.json();
  const a: Api = {
    ctx,
    token: j.accessToken,
    userId: j.user.id,
    async call(m, p, b) {
      const res = await ctx.fetch(`${BASE_URL}api/v1${p}`, {
        method: m,
        headers: { authorization: `Bearer ${a.token}` },
        ...(b !== undefined ? { data: b } : {}),
      });
      const t = await res.text();
      return { status: res.status(), body: t ? JSON.parse(t) : null };
    },
  };
  return a;
}
type Hooks = Record<string, (x?: string) => any>;
const hook = (app: ElectronApplication, name: string, arg?: string) =>
  app.evaluate(
    (_e, [n, a]) => (globalThis as unknown as { __libroE2E: Hooks }).__libroE2E[n!]!(a),
    [name, arg] as const,
  );

let app: ElectronApplication;
let userData: string;
let me: Api;
let other: Api;
let ts: { id: string };
let pageA: string;
let win: Page;

test.beforeAll(async () => {
  me = await api(ME);
  other = await api(OTHER);
  ts = (
    await other.call('POST', '/teamspaces', {
      name: `QA3 데스크톱 ${Date.now().toString(36)}`,
      visibility: 'closed',
    })
  ).body.teamspace;
  pageA = (
    await other.call('POST', '/pages', {
      teamspaceId: ts.id,
      title: `데스크톱 대상 ${Date.now().toString(36)}`,
    })
  ).body.page.id;
  // 시작할 때 안 읽은 알림을 비운다
  await me.call('POST', '/notifications/read', { all: true });
  userData = mkdtempSync(path.join(tmpdir(), 'libro-qa3-desk-'));
  app = await electron.launch({
    args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      LIBRO_DESKTOP_E2E: '1',
      LIBRO_DESKTOP_USER_DATA: userData,
      LIBRO_WEB_ORIGIN: ORIGIN,
      LIBRO_DESKTOP_BASE_PATH: BASE_PATH,
      LIBRO_DESKTOP_ALLOW_PLACEHOLDER_ICON: '1',
    },
  });
  win = await app.firstWindow();
});
test.afterAll(async () => {
  await app?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
  await me?.ctx.dispose();
  await other?.ctx.dispose();
});

test('DESK-01 e2e 웹(5290 base path)을 로드하고 보안 설정(contextIsolation·sandbox·nodeIntegration 끔), 브리지는 필요한 함수만', async () => {
  await win.waitForURL(new RegExp(`^${esc(BASE_URL)}login`));
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    const p = (w.webContents as any).getLastWebPreferences?.() ?? {};
    return {
      contextIsolation: p.contextIsolation,
      sandbox: p.sandbox,
      nodeIntegration: p.nodeIntegration,
    };
  });
  expect(prefs).toEqual({ contextIsolation: true, sandbox: true, nodeIntegration: false });
  expect(await win.evaluate(() => Object.keys((window as any).libroDesktop ?? {}).sort())).toEqual(
    [
      'getInfo',
      'onDeepLink',
      'onNotificationClick',
      'openWindow',
      'platform',
      'setBadge',
      'showNotification',
      'version',
    ].sort(),
  );
  expect(
    await win.evaluate(() => [typeof (window as any).require, typeof (window as any).process]),
  ).toEqual(['undefined', 'undefined']);
  await win.getByLabel('이메일').fill(`${ME}@sae-a.test`);
  await win.getByLabel('비밀번호').fill(PASSWORD);
  await win.getByRole('button', { name: '로그인', exact: true }).click();
  await win.getByRole('navigation', { name: '사이드바' }).waitFor();
});

test('DESK-02 NOTI-04 새 알림(공유) → OS 알림, 뱃지·탭 제목 = 안 읽은 수, 알림 클릭 → 그 페이지', async () => {
  const T0 = Date.now();
  const tl: string[] = [];
  win.on(
    'response',
    (r) =>
      /auth\/|rt\/tickets/.test(r.url()) &&
      tl.push(`+${Date.now() - T0} ${r.status()} ${r.url().split('v1/')[1]}`),
  );
  win.on(
    'framenavigated',
    (f) => f === win.mainFrame() && tl.push(`+${Date.now() - T0} nav ${f.url()}`),
  );
  (globalThis as any).__tl = tl;
  const unread0 = (await me.call('GET', '/notifications/unread-count')).body.count ?? 0;
  expect(
    (
      await other.call('POST', `/pages/${pageA}/grants`, {
        subjectType: 'user',
        subjectId: me.userId,
        role: 'edit',
      })
    ).status,
  ).toBe(200);
  await expect.poll(() => hook(app, 'notificationTags'), { timeout: 15_000 }).not.toEqual([]);
  const tags: string[] = await hook(app, 'notificationTags');
  const serverUnread = (await me.call('GET', '/notifications/unread-count')).body.count;
  expect(serverUnread).toBe(unread0 + 1);
  await expect.poll(() => hook(app, 'unreadCount'), { timeout: 10_000 }).toBe(serverUnread);
  expect(await hook(app, 'badgeText')).toBe(String(serverUnread));
  note(
    /^\(\d+\) /.test(await win.title()),
    `홈 화면 탭 제목에 안 읽은 수가 없음: ${JSON.stringify(await win.title())}`,
  );
  const lis = await hook(app, 'listening');
  note(
    lis.every((x: any) => x.notificationClick && x.deepLink),
    `알림 클릭 직전 웹 구독 상태 ${JSON.stringify(lis)} → 셸이 페이지를 새로 읽음`,
  );
  expect(await hook(app, 'clickNotification', tags.at(-1)!)).toBe(true);
  await win.waitForURL(new RegExp(`${esc(BASE_URL)}p/${pageA}`));
  await expect(win).toHaveTitle(new RegExp(`^\\(${serverUnread}\\) .+ - 세아리브로$`), {
    timeout: 10_000,
  });
  console.log('[DESK-02] 탭 제목:', JSON.stringify(await win.title()));
  await win.waitForTimeout(12_000);
  console.log('[DESK-02] 타임라인:', JSON.stringify(tl), 'url', win.url());
  // 클릭한 알림은 읽음 → 뱃지 0 (알림함을 한 번도 열지 않은 상태)
  await expect.poll(() => win.evaluate(() => 1).catch(() => 0)).toBe(1);
  const after = (await me.call('GET', '/notifications/unread-count')).body.count;
  note(after === unread0, `OS 알림 클릭 뒤에도 안 읽음 ${after}개(알림함을 열지 않은 상태)`);
});

test('DESK-03 딥링크 saealibro://p/<pageId> → 그 페이지, 틀린 링크는 무시', async () => {
  // 앞 테스트에서 이미 pageA에 있으므로 다른 곳(홈)으로 앱 안 이동 후 딥링크 (새로 고침 로그아웃 문제는 보고)
  // DESK-02 뒤 로그아웃되는 문제(보고)가 있으면 다시 로그인하고 진행한다
  await win.goto(`${BASE_URL}`);
  if (
    (await win
      .getByLabel('이메일')
      .isVisible()
      .catch(() => false)) ||
    /login/.test(win.url())
  ) {
    console.log('[DESK-03] 로그아웃 상태 → 다시 로그인');
    await win.getByLabel('이메일').fill(`${ME}@sae-a.test`);
    await win.getByLabel('비밀번호').fill(PASSWORD);
    await win.getByRole('button', { name: '로그인', exact: true }).click();
  }
  await win.getByRole('navigation', { name: '사이드바' }).waitFor();
  console.log('[DESK-03] listening:', JSON.stringify(await hook(app, 'listening')));
  const navs: string[] = [];
  win.on('framenavigated', (f) => f === win.mainFrame() && navs.push(f.url()));
  await win.evaluate(() => ((window as any).__qa3mark = 1));
  await hook(app, 'openDeepLinkUrl', `saealibro://p/${pageA}`);
  await win.waitForURL(`${BASE_URL}p/${pageA}`);
  await expect(win.getByRole('textbox', { name: /본문$/ })).toBeVisible();
  note(
    await win.evaluate(() => (window as any).__qa3mark === 1),
    '딥링크로 앱 전체를 다시 읽음(웹이 라우팅하지 않음)',
  );
  const url = win.url();
  await hook(app, 'openDeepLinkUrl', 'saealibro://p/not-a-uuid');
  await hook(app, 'openDeepLinkUrl', 'https://evil.example/p/x');
  expect(win.url()).toBe(url);
});

test('DESK-03 Ctrl+Enter(빠른 검색 결과)·브리지 openWindow로 새 창, 같은 세션', async () => {
  const title = psql(`SELECT title FROM pages WHERE id='${pageA}'`);
  await win.keyboard.press('Control+k');
  const dlg = win.getByRole('dialog', { name: /검색/ });
  await expect(dlg).toBeVisible();
  await win.keyboard.type(title);
  await expect(dlg.getByRole('option').first()).toHaveAccessibleName(new RegExp(esc(title)));
  await expect(dlg.getByRole('option', { selected: true })).toHaveAccessibleName(
    new RegExp(esc(title)),
  );
  const next = app.waitForEvent('window');
  await win.keyboard.press('Control+Enter');
  const w2 = await next;
  await w2.waitForLoadState('domcontentloaded');
  console.log('[DESK-03] 새 창 URL:', w2.url(), await hook(app, 'windowUrls'));
  await w2.waitForURL(new RegExp(`${esc(BASE_URL)}p/${pageA}`));
  await w2.getByRole('navigation', { name: '사이드바' }).waitFor({ timeout: 30_000 });
  await expect(w2.getByLabel('이메일')).toHaveCount(0);
  expect(await hook(app, 'windowUrls')).toHaveLength(2);
  await w2.close();
});

test('DESK-01 허용 origin·base path 밖 이동은 창 안에서 열지 않고 기본 브라우저로', async () => {
  const before = win.url();
  await win.evaluate(() => window.open('https://example.com/qa3-out', '_blank'));
  await win.evaluate((o) => {
    location.href = `${o}/code/ports/5280/`;
  }, ORIGIN);
  await expect
    .poll(() => hook(app, 'externalOpened'))
    .toEqual(expect.arrayContaining(['https://example.com/qa3-out', `${ORIGIN}/code/ports/5280/`]));
  expect(win.url()).toBe(before);
  const lis = await hook(app, 'listening');
  note(
    lis.every((x: any) => x.notificationClick && x.deepLink),
    `막힌 바깥 이동 뒤 웹 구독 상태 ${JSON.stringify(lis)}`,
  );
});

test('QA3 데스크톱 부분 실패 모음', () => {
  expect(issues).toEqual([]);
});
