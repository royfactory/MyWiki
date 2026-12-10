/* eslint-disable @typescript-eslint/no-explicit-any -- REST 응답은 테스트에서 느슨하게 읽는다 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  expect,
  request,
  test,
  type ElectronApplication,
} from '@playwright/test';

// 데스크톱 셸 ↔ 실제 웹 E2E (DESK-01~03). 사용자 화면(프록시 5280, base path /code/ports/5280/)을 셸에 로드한다.
// 개발 DB를 바꾸지 않는다: 시드 계정으로 로그인만 하고, 페이지는 읽기만 한다.
// 실행: LIBRO_DESKTOP_REAL_WEB=1 xvfb-run -a pnpm --filter @libro/desktop test:electron real-web --output=/tmp/libro-desk-e2e

test.skip(!process.env.LIBRO_DESKTOP_REAL_WEB, 'LIBRO_DESKTOP_REAL_WEB=1 이고 5280이 떠 있을 때만');
test.describe.configure({ mode: 'serial', timeout: 90_000 });

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = process.env.LIBRO_DESKTOP_REAL_WEB_URL ?? 'http://localhost:5280/code/ports/5280/';
const ORIGIN = new URL(BASE_URL).origin;
const BASE_PATH = new URL(BASE_URL).pathname;
const PASSWORD = process.env.LIBRO_SEED_PASSWORD ?? 'libro-dev-1234';
const HANDLE = process.env.LIBRO_DESKTOP_E2E_USER ?? 'admin';

type Hooks = {
  openDeepLinkUrl(url: string): void;
  externalOpened(): string[];
  windowUrls(): string[];
};
const hook = (app: ElectronApplication, name: keyof Hooks, arg?: string) =>
  app.evaluate(
    (_e, [n, a]) =>
      (globalThis as unknown as { __libroE2E: Record<string, (x?: string) => unknown> }).__libroE2E[
        n!
      ]!(a),
    [name, arg] as const,
  );

let app: ElectronApplication;
let userData: string;
let pageId: string;

test.beforeAll(async () => {
  // 읽기 전용: 로그인해서 보이는 페이지 하나의 ID를 고른다
  const ctx = await request.newContext({ extraHTTPHeaders: { origin: ORIGIN } });
  const r = await ctx.post(`${BASE_URL}api/v1/auth/login`, {
    data: { email: `${HANDLE}@sae-a.test`, password: PASSWORD },
  });
  expect(r.status(), await r.text()).toBe(200);
  const token = (await r.json()).accessToken as string;
  const get = async (p: string) =>
    (
      await ctx.get(`${BASE_URL}api/v1${p}`, { headers: { authorization: `Bearer ${token}` } })
    ).json();
  const ts: any = await get('/teamspaces');
  for (const t of ts.items as any[]) {
    const tree: any = await get(`/teamspaces/${t.id}/tree`);
    if (tree.items?.length) {
      pageId = tree.items[0].id;
      break;
    }
  }
  expect(pageId).toBeTruthy();
  await ctx.dispose();

  userData = mkdtempSync(path.join(tmpdir(), 'libro-desktop-real-'));
  app = await electron.launch({
    args: [APP, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      LIBRO_DESKTOP_E2E: '1',
      LIBRO_DESKTOP_USER_DATA: userData,
      LIBRO_WEB_ORIGIN: ORIGIN,
      LIBRO_DESKTOP_BASE_PATH: BASE_PATH,
    },
  });
});
test.afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

test('DESK-01 실제 웹을 로드하면 로그인 화면이 뜨고 브리지가 있다', async () => {
  const page = await app.firstWindow();
  await page.waitForURL(new RegExp(`^${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}login`));
  await expect(page.getByLabel('이메일')).toBeVisible();
  expect(await page.evaluate(() => Object.keys(window.libroDesktop ?? {}).sort())).toEqual(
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
  expect(await page.evaluate(() => typeof (window as never)['require'])).toBe('undefined');
  await page.screenshot({ path: '/tmp/libro-desk-e2e/real-login.png' });

  await page.getByLabel('이메일').fill(`${HANDLE}@sae-a.test`);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await page.getByRole('navigation', { name: '사이드바' }).waitFor();
});

test('DESK-03 딥링크 saealibro://p/<id> → 그 페이지로', async () => {
  const page = await app.firstWindow();
  await hook(app, 'openDeepLinkUrl', `saealibro://p/${pageId}`);
  await page.waitForURL(`${BASE_URL}p/${pageId}`);
  await page.getByRole('navigation', { name: '사이드바' }).waitFor();
  await expect(page.getByLabel('이메일')).toHaveCount(0);
  await page.screenshot({ path: '/tmp/libro-desk-e2e/real-deeplink.png' });
});

test('DESK-01 앱 밖 이동은 막고 기본 브라우저로', async () => {
  const page = await app.firstWindow();
  await page.evaluate(() => window.open('https://example.com/from-web', '_blank'));
  await page.evaluate((o) => {
    location.href = `${o}/outside-base`;
  }, ORIGIN);
  await expect
    .poll(() => hook(app, 'externalOpened'))
    .toEqual(['https://example.com/from-web', `${ORIGIN}/outside-base`]);
  expect(page.url()).toBe(`${BASE_URL}p/${pageId}`);
});

test('DESK-03 새 창에서 페이지 열기: 같은 세션(로그인 유지)', async () => {
  const page = await app.firstWindow();
  const next = app.waitForEvent('window');
  await page.evaluate((id) => window.libroDesktop!.openWindow({ target: { pageId: id } }), pageId);
  const w2 = await next;
  await w2.waitForURL(`${BASE_URL}p/${pageId}`);
  await w2.getByRole('navigation', { name: '사이드바' }).waitFor({ timeout: 30_000 });
  expect(await hook(app, 'windowUrls')).toHaveLength(2);
  await w2.screenshot({ path: '/tmp/libro-desk-e2e/real-new-window.png' });
});
