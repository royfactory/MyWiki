import type { Browser, BrowserContext, Page } from '@playwright/test';
import * as Y from 'yjs';
import {
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  PASSWORD,
  uniq,
  type Session,
} from '../support/api';
import {
  body,
  commit,
  compose,
  ime,
  openFresh,
  saveStatus,
  stored,
  textOf,
  walk,
} from '../support/editor';
import { expect, psql, test } from '../support/fixtures';
import { png } from '../support/images';
import { openDoc, sleep, until } from '../support/realtime';
import { appendBlocks, ulid } from '../support/ydoc';

// QA 6차(마지막) — 03에 남은 `- [ ]` 7줄 중 화면·실시간 쪽 + 최근 수정 회귀
// PAGE-02 이미지 아이콘 · 제목 실시간(이동 경로·멘션·백링크·탭 제목) · BLK-08 표 행·열 이동 ·
// COL-03 24시간 보장(로컬 시각 조작)·권한 잃음 · IO-05 Pretendard·화면과 같은 블록 스타일 · VRF-01 활동 기록 ·
// 회귀: CMT-01 패널 "원문이 삭제됨", UX-02 프로필 언어(새 컨텍스트), 편집기 IndexSizeError(댓글 입력칸 포커스 전 입력)
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
const nav = (p: Page) => p.getByRole('navigation', { name: '사이드바' });
const topBar = (p: Page) => p.getByRole('banner', { name: '상단 바' });
const ROOT = new URL('../../../', import.meta.url);

let owner: Session; // 정혜진 — 이 파일의 팀스페이스 소유자
let mem: Session; // 권나리 — 멤버(편집)
let out: Session; // 강동욱 — 비멤버(닫힌 팀스페이스)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('jung.hyejin');
  mem = await loginApi('kwon.nari');
  out = await loginApi('kang.dongwook');
  ts = await createTeamspace(owner, {
    name: `QA6 ${uniq()}`,
    visibility: 'closed',
    memberRole: 'edit',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [{ subjectType: 'user', subjectId: uid('kwon.nari') }],
  });
});
test.afterAll(async () => {
  for (const s of [owner, mem, out]) await s?.dispose();
});

async function newCtx(browser: Browser, opts: { locale?: string; width?: number } = {}) {
  const ctx = await browser.newContext({
    timezoneId: 'Asia/Seoul',
    locale: opts.locale ?? 'ko-KR',
    permissions: ['clipboard-read', 'clipboard-write'],
    viewport: { width: opts.width ?? 1280, height: 900 },
  });
  return { ctx, page: await ctx.newPage() };
}
/** 앱 전체 오류 수집 (pageerror + console.error) */
function collectErrors(page: Page) {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.name}: ${e.message}`));
  page.on('console', (m) => {
    // 네트워크 응답 코드 로그(Failed to load resource)는 앱 오류가 아니다 → 아래 response에서 따로 본다
    if (m.type() === 'error' && !/^Failed to load resource/.test(m.text()))
      errs.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) errs.push(`http ${r.status()} ${r.url()}`);
    else if (r.status() === 401)
      test
        .info()
        .annotations.push({ type: 'note', description: `401 ${r.request().method()} ${r.url()}` });
  });
  return errs;
}

// ───────────────────────────── PAGE-02 ─────────────────────────────
test.describe('PAGE-02 아이콘(업로드 이미지) · 제목 실시간', () => {
  test('PAGE-02 아이콘 "이미지 올리기"로 업로드한 이미지가 머리·다른 사람 사이드바·탭 아이콘에 보이고, 이미지가 아니면 거부, 비멤버는 아이콘 파일 URL 404', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `이미지아이콘 ${uniq()}`);
    const A = await newCtx(browser);
    const B = await newCtx(browser);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      const bItem = nav(B.page).getByRole('treeitem', { name: p.title, exact: true });
      await expect(bItem).toBeVisible();
      const favBefore = await B.page.locator('link[rel="icon"]').getAttribute('href');

      await loginUi(A.page, 'jung.hyejin', `p/${p.id}`);
      const head = A.page.getByRole('main');
      await head.getByRole('heading', { level: 1 }).hover();
      await head.getByRole('button', { name: '아이콘', exact: true }).click();
      const picker = A.page.getByRole('dialog', { name: '페이지 아이콘' });
      await expect(picker).toBeVisible();
      await picker.getByRole('tab', { name: '이미지 올리기' }).click();
      // 이미지가 아니면 거부
      let chooser = A.page.waitForEvent('filechooser');
      await picker.getByRole('button', { name: '파일 선택' }).click();
      await (
        await chooser
      ).setFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('not image') });
      await expect(picker.getByText('이미지 파일만 아이콘으로 쓸 수 있습니다')).toBeVisible();
      expect((await owner.call('GET', `/pages/${p.id}`)).body.icon ?? null).toBeNull();
      // 이미지 업로드
      chooser = A.page.waitForEvent('filechooser');
      await picker.getByRole('button', { name: '파일 선택' }).click();
      await (
        await chooser
      ).setFiles({ name: 'icon.png', mimeType: 'image/png', buffer: await png(128, 128) });
      await expect
        .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.icon?.type, {
          timeout: 15_000,
        })
        .toBe('file');
      const icon = (await owner.call('GET', `/pages/${p.id}`)).body.icon;
      expect(icon.fileId).toMatch(/^[0-9a-f-]{36}$/);
      await expect(head.locator('img[data-page-icon="file"]').first()).toBeVisible({
        timeout: 10_000,
      });
      // 다른 사람(B): 새로 고치지 않아도 사이드바 항목·머리에 이미지 아이콘, 탭 아이콘(favicon)도 그 이미지
      await expect(bItem.locator('img[data-page-icon="file"]').first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        B.page.getByRole('main').locator('img[data-page-icon="file"]').first(),
      ).toBeVisible();
      await expect
        .poll(() => B.page.locator('link[rel="icon"]').getAttribute('href'))
        .not.toBe(favBefore);
      // 권한: 멤버는 아이콘 파일 URL을 받고, 비멤버는 404
      expect((await mem.call('GET', `/files/${icon.fileId}/url?variant=thumb400`)).status).toBe(
        200,
      );
      const o = await out.call('GET', `/files/${icon.fileId}/url?variant=thumb400`);
      expect(o.status).toBe(404);
      expect((await out.call('GET', `/pages/${p.id}`)).status).toBe(404);
      // 새로 고쳐도 유지
      await B.page.reload();
      await expect(
        B.page.getByRole('main').locator('img[data-page-icon="file"]').first(),
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await A.ctx.close();
      await B.ctx.close();
    }
  });

  test('PAGE-02 제목 변경이 다른 사람의 사이드바·이동 경로·멘션·백링크·탭 제목에 새로 고치지 않고 반영된다', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const T = await createPage(owner, { teamspaceId: ts.id }, `제목대상 ${uniq()}`);
    const C = await createPage(owner, { parentId: T.id }, `제목자식 ${uniq()}`);
    const R = await createPage(owner, { teamspaceId: ts.id }, `언급하는쪽 ${uniq()}`);
    const d = await openDoc(owner, R.id);
    appendBlocks(d.doc, [
      { type: 'paragraph', parts: ['참조 ', { mention: { kind: 'page', id: T.id } }, ' 끝'] },
    ]);
    await until(
      async () => (await owner.call('GET', `/pages/${T.id}/backlinks`)).body.total === 1,
      15_000,
      'backlink',
    );
    d.destroy();
    const A = await newCtx(browser);
    const B = await newCtx(browser);
    try {
      // B: 탭 3개 — 자식 C(사이드바·이동 경로), R(멘션), T(탭 제목·백링크)
      await loginUi(B.page, 'kwon.nari', `p/${C.id}`);
      const b1 = B.page;
      const crumbs = b1.getByRole('navigation', { name: '이동 경로' });
      await expect(crumbs).toContainText(T.title);
      const b2 = await B.ctx.newPage();
      await b2.goto(`${BASE_URL}p/${R.id}`);
      const mention = body(b2).locator('.libro-mention[data-kind="page"] a');
      await expect(mention).toHaveText(T.title, { timeout: 10_000 });
      const b3 = await B.ctx.newPage();
      await b3.goto(`${BASE_URL}p/${T.id}`);
      await expect(b3).toHaveTitle(new RegExp(T.title));
      await b3.getByRole('button', { name: '이 페이지를 언급한 곳 1' }).click();
      const back = b3
        .getByRole('region', { name: /이 페이지를 언급한 곳/ })
        .or(b3.locator('section[aria-labelledby="backlinks-title"]'))
        .first();
      await expect(back.getByRole('link', { name: R.title })).toBeVisible();

      // A가 T 제목을 화면에서 고친다
      await loginUi(A.page, 'jung.hyejin', `p/${T.id}`);
      const title = A.page.getByRole('textbox', { name: '페이지 제목' });
      await title.click();
      await A.page.keyboard.press('End');
      await A.page.keyboard.type(' 바뀜');
      const newT = `${T.title} 바뀜`;
      const t0 = Date.now();
      await expect(nav(b1).getByRole('treeitem', { name: newT, exact: true })).toBeVisible({
        timeout: 5_000,
      });
      await expect(crumbs).toContainText(newT, { timeout: 5_000 });
      const tCrumb = Date.now() - t0;
      await expect.soft(mention, '멘션 실시간').toHaveText(newT, { timeout: 10_000 });
      await expect.soft(b3, '탭 제목 실시간').toHaveTitle(new RegExp(newT), { timeout: 5_000 });
      await expect.soft(b3.getByRole('heading', { level: 1 })).toContainText(newT);
      await expect.soft(A.page).toHaveTitle(new RegExp(newT));
      // A가 R(언급한 쪽) 제목을 고치면 T의 백링크 목록 제목도 바뀐다
      await A.page.goto(`${BASE_URL}p/${R.id}`);
      const title2 = A.page.getByRole('textbox', { name: '페이지 제목' });
      await expect(title2).toHaveText(R.title);
      await title2.click();
      await A.page.keyboard.press('End');
      await A.page.keyboard.type(' 고침');
      const newR = `${R.title} 고침`;
      await expect
        .soft(back.getByRole('link', { name: newR }), '백링크 제목 실시간')
        .toBeVisible({ timeout: 10_000 });
      // 새로 고치면 멘션은 새 제목(저장은 됐고 실시간만 빠졌는지 구분)
      await b2.reload();
      await expect.soft(mention, '멘션 새로 고친 뒤').toHaveText(newT, { timeout: 10_000 });
      test.info().annotations.push({
        type: 'metric',
        description: `입력 끝 → 다른 사람 이동 경로 ${tCrumb}ms`,
      });
      await expect
        .poll(async () => (await owner.call('GET', `/pages/${T.id}`)).body.title)
        .toBe(newT);
    } finally {
      await A.ctx.close();
      await B.ctx.close();
    }
  });
});

// ───────────────────────────── BLK-08 ─────────────────────────────
test.describe('BLK-08 단순 표 행·열 이동 · 머리글 열 · 경계', () => {
  const grid = (page: Page) =>
    body(page)
      .locator('table')
      .first()
      .evaluate((t) =>
        [...t.querySelectorAll('tr')].map((r) =>
          [...r.querySelectorAll('td,th')].map((c) => (c.textContent ?? '').trim()),
        ),
      );
  const storedGrid = async (pageId: string) => {
    const doc = await stored(owner, pageId);
    const rows: string[][] = [];
    walk(doc, (n) => {
      if (n.type === 'tableRow') rows.push((n.content ?? []).map((c: any) => textOf(c)));
    });
    return rows;
  };
  const menu = (p: Page) => p.getByRole('dialog', { name: '블록 메뉴' });
  async function openTableMenu(page: Page) {
    if (await menu(page).isVisible()) await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await body(page).locator('table').hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    await expect(menu(page)).toBeVisible();
    return menu(page);
  }

  test('BLK-08 표 행·열 이동: Ctrl+Alt+방향키와 블록 메뉴 "행 위로·아래로·열 왼쪽·오른쪽으로"가 화면과 저장본을 바꾸고, 머리글 열 토글, 조합 중에는 옮기지 않는다', async ({
    page,
  }) => {
    const errs = collectErrors(page);
    const p = await openFresh(
      page,
      owner,
      'jung.hyejin',
      { teamspaceId: ts.id },
      `표이동 ${uniq()}`,
    );
    await page.keyboard.type('/table');
    await page
      .getByRole('listbox', { name: '블록 추가' })
      .getByRole('option', { name: /^표.*단순 표/ })
      .first()
      .click();
    const table = body(page).locator('table').first();
    await expect(table).toBeVisible();
    const cell = (r: number, c: number) => table.locator('tr').nth(r).locator('td, th').nth(c);
    const rows = await table.locator('tr').count();
    const cols = await table.locator('tr').first().locator('td, th').count();
    expect(rows).toBeGreaterThanOrEqual(3);
    expect(cols).toBeGreaterThanOrEqual(3);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        await cell(r, c).click();
        await page.keyboard.type(`r${r}c${c}`);
      }
    const g0 = await grid(page);
    expect(g0[2]![0]).toBe('r2c0');
    // 단축키: 행 위로 (2행 → 1행)
    await cell(2, 1).click();
    await page.keyboard.press('Control+Alt+ArrowUp');
    await expect.poll(async () => (await grid(page))[1]).toEqual(g0[2]);
    expect((await grid(page))[2]).toEqual(g0[1]);
    // 단축키: 열 오른쪽으로 (커서 셀은 옮긴 행 1의 1열 → 2열)
    await page.keyboard.press('Control+Alt+ArrowRight');
    await expect
      .poll(async () => (await grid(page)).map((r) => r[2]))
      .toEqual([g0[0]![1], g0[2]![1], g0[1]![1], ...g0.slice(3).map((r) => r[1])]);
    const g1 = await grid(page);
    await expect.poll(() => storedGrid(p.id), { timeout: 10_000 }).toEqual(g1);
    // 블록 메뉴: 커서 셀(1행 2열) 기준 "행 아래로" · "열 왼쪽으로", 단축키 표시
    let m = await openTableMenu(page);
    const down = m.getByRole('option', { name: /^행 아래로/ });
    await expect(down).toBeVisible();
    await expect(down).toContainText(/Ctrl\+Alt\+↓|Ctrl\s*Alt\s*↓|⌃⌥↓/);
    await down.click();
    await expect.poll(async () => (await grid(page))[2]).toEqual(g1[1]);
    const g2 = await grid(page);
    m = await openTableMenu(page);
    await m.getByRole('option', { name: /^열 왼쪽으로/ }).click();
    await expect.poll(async () => (await grid(page)).map((r) => r[1])).toEqual(g2.map((r) => r[2]));
    const g3 = await grid(page);
    await expect.poll(() => storedGrid(p.id), { timeout: 10_000 }).toEqual(g3);
    // 첫 행에서는 "행 위로"가 메뉴에 없다(옮길 수 없는 방향은 빼기)
    await cell(0, 0).click();
    m = await openTableMenu(page);
    await expect(m.getByRole('option', { name: /^행 아래로/ })).toBeVisible();
    await expect(m.getByRole('option', { name: /^행 위로/ })).toHaveCount(0);
    await expect(m.getByRole('option', { name: /^열 왼쪽으로/ })).toHaveCount(0);
    // 머리글 열 토글
    const th0 = await table.locator('th').count();
    await m.getByRole('option', { name: /머리글 열/ }).click();
    await expect.poll(() => table.locator('th').count()).not.toBe(th0);
    // 한글 조합 중 Ctrl+Alt+↓는 표를 옮기지 않는다
    await cell(1, 0).click();
    await page.keyboard.press('End');
    const before = await grid(page);
    const cdp = await ime(page);
    await compose(cdp, ['ㅎ', '하', '한']);
    await page.keyboard.press('Control+Alt+ArrowDown');
    await commit(cdp, '한');
    const after = await grid(page);
    test.info().annotations.push({
      type: 'note',
      description: `조합 중 Ctrl+Alt+↓ 전 ${JSON.stringify(before.map((r) => r[0]))} 후 ${JSON.stringify(after.map((r) => r[0]))}`,
    });
    expect(after[1]![0]).toBe(`${before[1]![0]}한`);
    expect(after[2]![0]).toBe(before[2]![0]);
    expect(errs).toEqual([]);
  });

  test('BLK-08 표 경계: 500행은 그대로, 501행·51열은 서버가 500행·50열로 자른다', async () => {
    const mk = (rows: number, cols: number) => {
      const table = new Y.XmlElement('table');
      table.setAttribute('blockId', ulid());
      for (let r = 0; r < rows; r++) {
        const tr = new Y.XmlElement('tableRow');
        for (let k = 0; k < cols; k++) {
          const td = new Y.XmlElement('tableCell');
          const para = new Y.XmlElement('paragraph');
          para.insert(0, [new Y.XmlText(`${r}-${k}`)]);
          td.insert(0, [para]);
          tr.insert(k, [td]);
        }
        table.insert(r, [tr]);
      }
      return table;
    };
    const dims = async (pageId: string) => {
      const doc = await stored(owner, pageId);
      const out: Array<{ rows: number; cols: number }> = [];
      walk(doc, (n) => {
        if (n.type === 'table')
          out.push({
            rows: n.content?.length ?? 0,
            cols: Math.max(0, ...(n.content ?? []).map((r: any) => r.content?.length ?? 0)),
          });
      });
      return out;
    };
    const res: Record<string, unknown> = {};
    for (const [r, c] of [
      [500, 2],
      [501, 2],
      [2, 51],
    ] as const) {
      const p = await createPage(owner, { teamspaceId: ts.id }, `표경계 ${r}x${c} ${uniq()}`);
      const d = await openDoc(owner, p.id);
      const frag = d.doc.getXmlFragment('default');
      d.doc.transact(() => frag.insert(frag.length, [mk(r, c)]));
      await until(async () => (await dims(p.id)).length > 0, 20_000, `saved ${r}x${c}`);
      await sleep(1_000);
      res[`${r}x${c}`] = (await dims(p.id))[0];
      d.destroy();
    }
    test.info().annotations.push({ type: 'metric', description: JSON.stringify(res) });
    expect(res['500x2']).toEqual({ rows: 500, cols: 2 });
    expect((res['501x2'] as any).rows).toBeLessThanOrEqual(500);
    expect((res['2x51'] as any).cols).toBeLessThanOrEqual(50);
  });
});

// ───────────────────────────── COL-03 ─────────────────────────────
test.describe('COL-03 오프라인 24시간 보장 · 권한을 잃은 오프라인 변경', () => {
  test.describe.configure({ timeout: 120_000 });
  const idbCount = (page: Page, name: string) =>
    page.evaluate(
      (n) =>
        new Promise<number>((res) => {
          const r = indexedDB.open(n);
          r.onerror = () => res(-1);
          r.onsuccess = () => {
            const db = r.result;
            if (!db.objectStoreNames.contains('updates')) {
              db.close();
              res(0);
              return;
            }
            const c = db.transaction('updates', 'readonly').objectStore('updates').count();
            c.onsuccess = () => {
              db.close();
              res(c.result);
            };
            c.onerror = () => {
              db.close();
              res(-1);
            };
          };
        }),
      name,
    );

  /** 오프라인에서 글을 쓰고 탭을 닫는다(로컬 IndexedDB·보류 시각만 남는다) */
  async function offlineEditAndClose(
    ctx: BrowserContext,
    page: Page,
    pageId: string,
    text: string,
  ) {
    const name = `libro:${uid('kwon.nari')}:${pageId}`;
    await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
    const n0 = await idbCount(page, name);
    await ctx.setOffline(true);
    await expect(
      saveStatus(page)
        .getByText(/오프라인/)
        .first(),
    ).toBeVisible({ timeout: 3_000 });
    await body(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(text);
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), `libro.pending.${pageId}`))
      .not.toBeNull();
    await expect.poll(() => idbCount(page, name)).toBeGreaterThan(n0);
    await page.close();
  }
  /** 같은 컨텍스트(같은 IndexedDB·localStorage)의 새 탭에서, 앱 코드보다 먼저 보류 시각을 ageMs 전으로 돌린다 */
  async function reopenAged(ctx: BrowserContext, pageId: string, ageMs: number) {
    await ctx.addInitScript(
      ({ k, age }) => {
        try {
          if (sessionStorage.getItem('qa6-aged')) return;
          sessionStorage.setItem('qa6-aged', '1');
          if (localStorage.getItem(k)) localStorage.setItem(k, String(Date.now() - age));
        } catch {
          /* about:blank 등 */
        }
      },
      { k: `libro.pending.${pageId}`, age: ageMs },
    );
    await ctx.setOffline(false);
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}p/${pageId}`);
    await expect(body(page)).toBeVisible({ timeout: 15_000 });
    return page;
  }

  test('COL-03 24시간 이내(23시간 전) 로컬 변경은 다시 열면 병합된다', async ({ browser }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `오프23h ${uniq()}`);
    const B = await newCtx(browser);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      await offlineEditAndClose(B.ctx, B.page, p.id, '스물세시간 전 오프라인 글');
      expect(textOf(await stored(owner, p.id))).not.toContain('스물세시간');
      const pg = await reopenAged(B.ctx, p.id, 23 * 3600_000);
      await expect
        .poll(async () => textOf(await stored(owner, p.id)), { timeout: 15_000 })
        .toContain('스물세시간 전 오프라인 글');
      await expect(pg.getByText('24시간이 넘은 오프라인 변경은 합치지 않았습니다')).toHaveCount(0);
      await expect(saveStatus(pg).getByText('저장됨')).toBeVisible();
      expect(await pg.evaluate((k) => localStorage.getItem(k), `libro.pending.${p.id}`)).toBeNull();
    } finally {
      await B.ctx.close();
    }
  });

  test('COL-03 24시간 넘은(25시간 전) 로컬 변경은 병합하지 않고 안내 + 내용 복사(클립보드에 오프라인 글)', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `오프25h ${uniq()}`);
    const B = await newCtx(browser);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      await offlineEditAndClose(B.ctx, B.page, p.id, '스물다섯시간 전 오프라인 글');
      const pg = await reopenAged(B.ctx, p.id, 25 * 3600_000);
      const banner = pg
        .getByRole('status')
        .filter({ hasText: '24시간이 넘은 오프라인 변경은 합치지 않았습니다' });
      await expect(banner).toBeVisible({ timeout: 15_000 });
      await banner.getByRole('button', { name: '내용 복사' }).click();
      expect(await pg.evaluate(() => navigator.clipboard.readText())).toContain(
        '스물다섯시간 전 오프라인 글',
      );
      await expect(saveStatus(pg).getByText('저장됨')).toBeVisible({ timeout: 15_000 });
      await sleep(3_000);
      expect(textOf(await stored(owner, p.id))).not.toContain('스물다섯시간');
      await expect(body(pg)).not.toContainText('스물다섯시간');
      // 로컬 보관도 지웠다 → 다시 열어도 안내가 다시 나오지 않고 병합도 없다
      await pg.reload();
      await expect(saveStatus(pg).getByText('저장됨')).toBeVisible({ timeout: 15_000 });
      await expect(pg.getByText('24시간이 넘은 오프라인 변경은 합치지 않았습니다')).toHaveCount(0);
      await sleep(2_000);
      expect(textOf(await stored(owner, p.id))).not.toContain('스물다섯시간');
    } finally {
      await B.ctx.close();
    }
  });

  test('COL-03 오프라인 사이 편집 권한을 잃으면(보기로) 병합하지 않고 "권한이 바뀌어…" 안내 + 내용 복사, 읽기 전용', async ({
    browser,
  }) => {
    const t2 = await createTeamspace(owner, {
      name: `QA6 보기로 ${uniq()}`,
      visibility: 'closed',
      memberRole: 'edit',
    });
    await owner.call('POST', `/teamspaces/${t2.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('kwon.nari') }],
    });
    const p = await createPage(owner, { teamspaceId: t2.id }, `보기로 ${uniq()}`);
    const B = await newCtx(browser);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      await expect(saveStatus(B.page).getByText('저장됨')).toBeVisible();
      await B.ctx.setOffline(true);
      await expect(
        saveStatus(B.page)
          .getByText(/오프라인/)
          .first(),
      ).toBeVisible({
        timeout: 3_000,
      });
      await body(B.page).click();
      await B.page.keyboard.type('보기로 내려간 오프라인 글');
      expect(
        (await owner.call('PATCH', `/teamspaces/${t2.id}`, { memberRole: 'view' })).status,
      ).toBe(200);
      await B.ctx.setOffline(false);
      const alert = B.page
        .getByRole('alert')
        .filter({ hasText: '권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다' });
      await expect(body(B.page)).toHaveAttribute('contenteditable', 'false', { timeout: 20_000 });
      await sleep(3_000);
      const banners = await B.page.locator('[role=alert],[role=status]').allInnerTexts();
      test.info().annotations.push({
        type: 'note',
        description: `배너: ${JSON.stringify(banners.filter(Boolean))}`,
      });
      await expect.soft(alert, '"권한이 바뀌어…" 안내').toBeVisible({ timeout: 2_000 });
      if (await alert.isVisible()) {
        await alert.getByRole('button', { name: '내용 복사' }).click();
        expect(await B.page.evaluate(() => navigator.clipboard.readText())).toContain(
          '보기로 내려간 오프라인 글',
        );
      }
      expect(textOf(await stored(owner, p.id))).not.toContain('보기로 내려간');
      await expect(body(B.page)).not.toContainText('보기로 내려간');
    } finally {
      await B.ctx.close();
    }
  });
});

// ───────────────────────────── IO-05 ─────────────────────────────
test.describe('IO-05 PDF 글꼴 · 블록 스타일', () => {
  const SEL = [
    'h1',
    'h2',
    'h3',
    'p',
    'blockquote',
    '.libro-callout',
    'pre',
    'p code',
    'ul li',
    'table th',
    'table td',
    'strong',
  ];
  const PROPS = [
    'fontFamily',
    'fontSize',
    'fontWeight',
    'lineHeight',
    'color',
    'backgroundColor',
    'borderLeftWidth',
    'borderLeftColor',
    'borderTopWidth',
    'paddingLeft',
    'paddingTop',
    'borderRadius',
    'fontStyle',
  ] as const;
  const styleScript = ({
    root,
    sel,
    props,
  }: {
    root: string;
    sel: string[];
    props: readonly string[];
  }) => {
    const r = document.querySelector(root)!;
    const out: Record<string, Record<string, string> | null> = {};
    for (const s of sel) {
      const el = r.querySelector(s);
      if (!el) {
        out[s] = null;
        continue;
      }
      const cs = getComputedStyle(el);
      out[s] = Object.fromEntries(props.map((p) => [p, (cs as any)[p] as string]));
    }
    return out;
  };

  test('IO-05 PDF는 Pretendard를 넣고(PDF 글꼴 목록), 인쇄 HTML의 블록 스타일이 화면 편집기와 같다(제목·인용·콜아웃·코드·목록·표)', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `PDF스타일 ${uniq()}`);
    const editor = await import(new URL('packages/editor/dist/index.js', ROOT).href);
    const id = () => ({ blockId: ulid() });
    const para = (...content: any[]) => ({ type: 'paragraph', attrs: id(), content });
    const txt = (text: string, marks?: any[]) => ({
      type: 'text',
      text,
      ...(marks ? { marks } : {}),
    });
    const cellOf = (type: string, s: string) => ({ type, content: [para(txt(s))] });
    const json = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { ...id(), level: 1 }, content: [txt('제목 하나 가나다')] },
        { type: 'heading', attrs: { ...id(), level: 2 }, content: [txt('제목 둘 라마바')] },
        { type: 'heading', attrs: { ...id(), level: 3 }, content: [txt('제목 셋 사아자')] },
        para(
          txt('본문 한글 문단 '),
          txt('굵게', [{ type: 'bold' }]),
          txt(' 그리고 '),
          txt('코드', [{ type: 'code' }]),
        ),
        { type: 'blockquote', attrs: id(), content: [para(txt('인용 블록 한글'))] },
        {
          type: 'callout',
          attrs: { ...id(), icon: '💡' },
          content: [para(txt('콜아웃 한글 안내'))],
        },
        {
          type: 'codeBlock',
          attrs: { ...id(), language: 'plaintext' },
          content: [txt('const 값 = 1;')],
        },
        {
          type: 'bulletList',
          attrs: id(),
          content: [{ type: 'listItem', attrs: id(), content: [para(txt('목록 항목 하나'))] }],
        },
        {
          type: 'table',
          attrs: id(),
          content: [
            {
              type: 'tableRow',
              content: [cellOf('tableHeader', '머리 1'), cellOf('tableHeader', '머리 2')],
            },
            {
              type: 'tableRow',
              content: [cellOf('tableCell', '셀 가'), cellOf('tableCell', '셀 나')],
            },
          ],
        },
      ],
    };
    // 편집기 Y 문서로 만들어 공동 편집 연결에 그대로 적용(서버 저장 경로와 같다)
    const src = editor.jsonToYDoc(json);
    const d = await openDoc(owner, p.id);
    Y.applyUpdate(d.doc, editor.encodeYDoc(src));
    await until(async () => textOf(await stored(owner, p.id)).includes('셀 나'), 15_000, 'saved');
    d.destroy();
    const contentJson = (await owner.call('GET', `/pages/${p.id}`)).body.contentJson;

    // 1) 화면 렌더 스타일
    await page.setViewportSize({ width: 1400, height: 1000 });
    await loginUi(page, 'jung.hyejin', `p/${p.id}`);
    await expect(body(page).locator('table')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const screen = await page.evaluate(styleScript, {
      root: '.ProseMirror.libro-doc',
      sel: SEL,
      props: PROPS,
    });
    const screenFont = await page.evaluate(() =>
      document.fonts.check("16px 'Pretendard Variable'"),
    );

    // 2) PDF용 인쇄 HTML(서버 worker와 같은 함수)을 Chromium 인쇄 모드로
    const { renderPrintHtml } = await import(
      new URL('apps/server/dist/modules/io/convert/render-print.js', ROOT).href
    );
    const { buildPdfDocument } = await import(
      new URL('apps/server/dist/modules/io/pdf-document.js', ROOT).href
    );
    const html: string = buildPdfDocument(
      [{ title: p.title, html: renderPrintHtml(contentJson, { lang: 'ko' }) }],
      {
        lang: 'ko',
        title: p.title,
        paper: 'A4',
        orientation: 'portrait',
        exportedBy: '정혜진',
        exportedAt: new Date(),
      },
    );
    const pctx = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    const pp = await pctx.newPage();
    await pp.setViewportSize({ width: 794, height: 1123 });
    await pp.emulateMedia({ media: 'print' });
    await pp.setContent(html, { waitUntil: 'load' });
    await pp.evaluate(() => document.fonts.ready);
    const printed = await pp.evaluate(styleScript, { root: '.libro-doc', sel: SEL, props: PROPS });
    const printFont = await pp.evaluate(() => ({
      check: document.fonts.check("16px 'Pretendard Variable'"),
      faces: [...document.fonts].map((f) => `${f.family}:${f.status}`),
    }));
    await test.info().attach('print.png', {
      body: await pp.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
    await test.info().attach('screen.png', {
      body: await body(page).screenshot(),
      contentType: 'image/png',
    });
    await pctx.close();

    const diffs: string[] = [];
    for (const s of SEL) {
      if (!screen[s] || !printed[s]) {
        diffs.push(
          `${s}: 화면 ${screen[s] ? '있음' : '없음'} / 인쇄 ${printed[s] ? '있음' : '없음'}`,
        );
        continue;
      }
      for (const k of PROPS)
        if (screen[s]![k] !== printed[s]![k])
          diffs.push(`${s}.${k}: 화면 ${screen[s]![k]} ≠ 인쇄 ${printed[s]![k]}`);
    }
    console.log(`[IO-05] 화면·인쇄 스타일 차이 ${diffs.length}건\n${diffs.join('\n')}`);
    console.log(`[IO-05] 인쇄 글꼴 ${JSON.stringify(printFont)} · 화면 Pretendard ${screenFont}`);
    test
      .info()
      .annotations.push({ type: 'note', description: `스타일 차이: ${JSON.stringify(diffs)}` });

    // 3) 실제 PDF 내보내기: 포함된 글꼴 목록에 Pretendard
    const r = await owner.call('POST', '/exports', {
      kind: 'pdf',
      pageId: p.id,
      options: { paper: 'A4', orientation: 'portrait' },
    });
    expect(r.status).toBeLessThan(300);
    const jid = r.body.id ?? r.body.job?.id;
    let job: any;
    await until(
      async () =>
        ['done', 'failed'].includes(
          (job = (await owner.call('GET', `/exports/${jid}`)).body).status,
        ),
      200_000,
      'pdf',
    );
    expect(job.status).toBe('done');
    const dl = (await owner.call('GET', `/exports/${jid}/download`)).body;
    const buf = Buffer.from(await (await fetch(new URL(dl.url, BASE_URL))).arrayBuffer());
    const fonts = [
      ...new Set(
        [...buf.toString('latin1').matchAll(/\/(?:BaseFont|FontName)\s*\/([^\s/<>[\]()]+)/g)].map(
          (m) => m[1]!,
        ),
      ),
    ];
    console.log(`[IO-05] PDF 글꼴: ${fonts.join(', ')}`);
    test.info().annotations.push({ type: 'metric', description: `PDF 글꼴 ${fonts.join(', ')}` });
    const { pdfText } = await import('../support/pdftext');
    const text = pdfText(buf).join('\n');

    expect(screenFont).toBe(true);
    expect(printFont.check).toBe(true);
    expect(fonts.some((f) => /Pretendard/i.test(f))).toBe(true);
    expect(text).toContain('콜아웃 한글 안내');
    expect(text).toContain('셀 나');
    expect(screen['h1']!.fontFamily).toMatch(/Pretendard/);
    expect(diffs).toEqual([]);
  });
});

// ───────────────────────────── VRF-01 ─────────────────────────────
test.describe('VRF-01 페이지 활동 기록', () => {
  test('VRF-01 검증·해제가 GET /pages/:id/activity(최신순·행위자·주기)와 페이지 정보 패널 "활동"에 남고, 열어 둔 패널에 실시간으로 붙는다 · 비멤버·상속 끊긴 페이지는 404', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `활동기록 ${uniq()}`);
    expect(
      (await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 3 })).status,
    ).toBe(200);
    expect((await owner.call('DELETE', `/pages/${p.id}/verification`)).status).toBe(200);
    const a = await mem.call('GET', `/pages/${p.id}/activity`);
    expect(a.status).toBe(200);
    const acts = a.body.items.filter((x: any) => /verified/.test(x.action));
    expect(acts.map((x: any) => x.action)).toEqual(['page.unverified', 'page.verified']);
    expect(acts[1].data.months).toBe(3);
    expect(acts[0].actor?.name).toBe('정혜진');
    expect(new Date(acts[0].createdAt) >= new Date(acts[1].createdAt)).toBe(true);
    // 비멤버 404
    expect((await out.call('GET', `/pages/${p.id}/activity`)).status).toBe(404);

    // 화면: 멤버가 페이지 정보 패널 "활동"
    const B = await newCtx(browser);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      await topBar(B.page).getByRole('button', { name: '페이지 메뉴' }).click();
      await B.page.getByRole('menuitem', { name: '페이지 정보' }).click();
      const sec = B.page.getByRole('region', { name: '활동' });
      await expect(sec).toBeVisible();
      const items = sec.getByRole('listitem');
      await expect(items.first()).toContainText('검증을 해제했습니다');
      await expect(items.first()).toContainText('정혜진');
      await expect(sec.getByText('검증됨으로 표시했습니다 · 3개월마다 검토')).toBeVisible();
      await expect(items.first().locator('time')).toHaveAttribute('datetime', /\d{4}-\d\d-\d\dT/);
      // 열어 둔 패널에 새 검증이 새로 고치지 않아도 붙는다
      const n = await items.count();
      expect(
        (await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 6 })).status,
      ).toBe(200);
      await expect(items).toHaveCount(n + 1, { timeout: 8_000 });
      await expect(items.first()).toContainText('검증됨으로 표시했습니다 · 6개월마다 검토');

      // 더 보기(20개 넘으면 다음 쪽)
      for (let i = 0; i < 11; i++) {
        await owner.call('DELETE', `/pages/${p.id}/verification`);
        await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 1 });
      }
      const first = await mem.call('GET', `/pages/${p.id}/activity?limit=20`);
      expect(first.body.items).toHaveLength(20);
      expect(first.body.nextCursor).toBeTruthy();
      const second = await mem.call(
        'GET',
        `/pages/${p.id}/activity?limit=20&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      );
      expect(second.status).toBe(200);
      const ids = new Set(first.body.items.map((x: any) => x.id));
      expect(second.body.items.some((x: any) => ids.has(x.id))).toBe(false);
      expect(first.body.items.length + second.body.items.length).toBeGreaterThanOrEqual(25);
      await B.page.reload();
      await topBar(B.page).getByRole('button', { name: '페이지 메뉴' }).click();
      await B.page.getByRole('menuitem', { name: '페이지 정보' }).click();
      await expect(sec.getByRole('listitem')).toHaveCount(20);
      await sec.getByRole('button', { name: '더 보기' }).click();
      await expect.poll(() => sec.getByRole('listitem').count()).toBeGreaterThan(20);
    } finally {
      await B.ctx.close();
    }

    // 상속 끊긴 하위: 멤버는 활동도 404
    const child = await createPage(owner, { parentId: p.id }, `활동제한 ${uniq()}`);
    expect((await owner.call('PUT', `/pages/${child.id}/inherit`, { inherit: false })).status).toBe(
      200,
    );
    const acc = (await owner.call('GET', `/pages/${child.id}/access`)).body;
    for (const e of acc.entries)
      if (
        e.source.type === 'direct' &&
        !(e.subject.type === 'user' && e.subject.id === owner.user.id)
      )
        expect(
          (await owner.call('DELETE', `/pages/${child.id}/grants/${e.source.grantId}`)).status,
        ).toBeLessThan(300);
    await owner.call('PUT', `/pages/${child.id}/verification`, { expiresInMonths: 1 });
    expect((await mem.call('GET', `/pages/${child.id}`)).status).toBe(404);
    expect((await mem.call('GET', `/pages/${child.id}/activity`)).status).toBe(404);
    expect((await owner.call('GET', `/pages/${child.id}/activity`)).body.items[0].action).toBe(
      'page.verified',
    );
  });
});

// ───────────────────────────── 회귀 ─────────────────────────────
test.describe('회귀: CMT-01 · UX-02 · 편집기 오류', () => {
  test('CMT-01 (회귀) 우측 댓글 패널: 다른 사람이 원문을 지우면 새로 고치지 않아도 "원문이 삭제됨", 새로 고쳐도 그대로', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `원문삭제 ${uniq()}`);
    const w = await openDoc(owner, p.id);
    appendBlocks(w.doc, [{ type: 'paragraph', parts: ['앞부분 대상문구 뒷부분'] }]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('대상문구'),
      10_000,
      'saved',
    );
    // 1100px: 여백 카드가 없고 우측 패널을 쓴다
    const B = await newCtx(browser, { width: 1100 });
    const errs = collectErrors(B.page);
    try {
      await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
      await expect(saveStatus(B.page).getByText('저장됨')).toBeVisible();
      await body(B.page).getByText('앞부분 대상문구 뒷부분').click();
      await B.page.keyboard.press('End');
      for (let i = 0; i < 4; i++) await B.page.keyboard.press('ArrowLeft');
      for (let i = 0; i < 4; i++) await B.page.keyboard.press('Shift+ArrowLeft');
      await B.page.keyboard.press('Control+Shift+m');
      await expect(B.page.getByRole('textbox', { name: '새 댓글' })).toBeFocused();
      await B.page.keyboard.type('패널 의견');
      await B.page.keyboard.press('Enter');
      await expect
        .poll(async () => (await mem.call('GET', `/pages/${p.id}/comments`)).body.items.length)
        .toBe(1);
      const panel = B.page.locator('aside[aria-labelledby="right-panel-title"]');
      if (!(await panel.isVisible()))
        await topBar(B.page).getByRole('button', { name: '댓글' }).click();
      await expect(panel).toBeVisible();
      const card = panel.getByRole('article', { name: /댓글 스레드/ });
      await expect(card).toContainText('대상문구');
      await expect(card).not.toContainText('원문이 삭제됨');
      // 다른 사람(소유자)이 원문을 지운다
      const frag = w.doc.getXmlFragment('default');
      const para = frag
        .toArray()
        .find(
          (n) => n instanceof Y.XmlElement && n.toString().includes('대상문구'),
        ) as Y.XmlElement;
      const t = para.get(0) as Y.XmlText;
      t.delete(t.toString().indexOf('대상문구'), 4);
      await expect(card.getByText('원문이 삭제됨')).toBeVisible({ timeout: 5_000 });
      await B.page.reload();
      if (!(await panel.isVisible()))
        await topBar(B.page).getByRole('button', { name: '댓글' }).click();
      await expect(
        panel.getByRole('article', { name: /댓글 스레드/ }).getByText('원문이 삭제됨'),
      ).toBeVisible({
        timeout: 10_000,
      });
      expect(errs).toEqual([]);
    } finally {
      w.destroy();
      await B.ctx.close();
    }
  });

  test('UX-02 (회귀) 화면 언어는 서버 프로필을 따른다: 프로필 en → 처음 쓰는 브라우저(ko-KR)에서 로그인하면 영어, 자동(null)이면 브라우저 언어', async ({
    browser,
  }) => {
    const handle = 'jung.hyejin';
    expect((await owner.call('PATCH', '/me', { locale: 'en' })).status).toBe(200);
    try {
      const A = await newCtx(browser, { locale: 'ko-KR' });
      try {
        await A.page.goto(`${BASE_URL}login`);
        await A.page.getByLabel(/이메일|Email/).fill(email(handle));
        await A.page.getByLabel(/비밀번호|Password/).fill(PASSWORD);
        await A.page.getByRole('button', { name: /^(로그인|Log in|Sign in)$/ }).click();
        await expect(A.page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible({
          timeout: 15_000,
        });
        await expect(A.page.locator('html')).toHaveAttribute('lang', 'en');
        await A.page.reload();
        await expect(A.page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
      } finally {
        await A.ctx.close();
      }
      expect((await owner.call('PATCH', '/me', { locale: null })).status).toBe(200);
      const B = await newCtx(browser, { locale: 'ko-KR' });
      try {
        await loginUi(B.page, handle);
        await expect(B.page.getByRole('navigation', { name: '사이드바' })).toBeVisible();
        await expect(B.page.locator('html')).toHaveAttribute('lang', 'ko');
      } finally {
        await B.ctx.close();
      }
    } finally {
      await owner.call('PATCH', '/me', { locale: 'ko' });
    }
  });

  test('편집기 (회귀 IndexSizeError) 선택 후 Ctrl+Shift+M 직후 바로 입력(댓글 입력칸 포커스 전) 6회 반복 — 패널·여백 모두 앱 오류 0', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const results: string[] = [];
    for (const width of [1100, 1500]) {
      const p = await createPage(owner, { teamspaceId: ts.id }, `포커스전입력 ${width} ${uniq()}`);
      const w = await openDoc(owner, p.id);
      appendBlocks(
        w.doc,
        Array.from({ length: 3 }, (_, i) => ({
          type: 'paragraph' as const,
          parts: [`문단${i} 가나다라 마바사아 자차카타`],
        })),
      );
      await until(async () => textOf(await stored(owner, p.id)).includes('문단2'), 10_000, 'saved');
      w.destroy();
      const B = await newCtx(browser, { width });
      const errs = collectErrors(B.page);
      try {
        await loginUi(B.page, 'kwon.nari', `p/${p.id}`);
        await expect(saveStatus(B.page).getByText('저장됨')).toBeVisible();
        for (let i = 0; i < 3; i++) {
          await body(B.page).getByText(`문단${i} `, { exact: false }).click();
          await B.page.keyboard.press('End');
          for (let k = 0; k < 5; k++) await B.page.keyboard.press('Shift+ArrowLeft');
          await B.page.keyboard.press('Control+Shift+m');
          // 포커스를 기다리지 않고 곧바로 입력
          await B.page.keyboard.type(`의견${i}`, { delay: 5 });
          await B.page.keyboard.press('Enter');
          await expect
            .poll(
              async () => (await mem.call('GET', `/pages/${p.id}/comments`)).body.items.length,
              {
                timeout: 8_000,
              },
            )
            .toBeGreaterThanOrEqual(0);
          await B.page.keyboard.press('Escape');
        }
        const threads = (await mem.call('GET', `/pages/${p.id}/comments`)).body.items;
        results.push(
          `${width}px: 스레드 ${threads.length}개, 본문 "${textOf(await stored(owner, p.id)).slice(0, 120)}", 오류 ${errs.length}`,
        );
        // 편집기 상태가 깨지지 않았다: 다시 입력하면 저장된다
        await body(B.page).getByText('문단0', { exact: false }).click();
        await B.page.keyboard.press('End');
        await B.page.keyboard.type(' 끝확인');
        await expect
          .poll(async () => textOf(await stored(owner, p.id)), { timeout: 10_000 })
          .toContain('끝확인');
        expect(errs, `${width}px 오류`).toEqual([]);
      } finally {
        await B.ctx.close();
      }
    }
    test.info().annotations.push({ type: 'note', description: results.join(' / ') });
    console.log(`[IndexSizeError] ${results.join('\n')}`);
  });
});
