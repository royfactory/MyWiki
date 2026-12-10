import { loadavg } from 'node:os';
import type { Page } from '@playwright/test';
import {
  API,
  BASE_URL,
  createPage,
  createTeamspace,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { expect, redisCli, test } from '../support/fixtures';
import { openDoc, until } from '../support/realtime';
import { appendBlocks, type Block } from '../support/ydoc';

// QA 3차 — NFR-01(블록 300개 페이지 첫 화면 p95 800ms, 재방문 300ms) · NFR-05(행 5,000개 표 첫 화면 p95 1초)
// e2e 격리 스택(5290, 개발용 웹 서버·빌드), 같은 VM(4코어). 회차마다 load average를 같이 남긴다.
const RUNS = Number(process.env.QA3_PERF_RUNS ?? 7);
const BASE_PATH = new URL(BASE_URL).pathname;
let owner: Session;
let ts: { id: string };
test.describe.configure({ timeout: 600_000 });
test.beforeAll(async () => {
  owner = await loginApi('lim.junho');
  ts = await createTeamspace(owner, { name: `QA3 성능 ${uniq()}`, visibility: 'closed' });
});
test.afterAll(async () => owner?.dispose());

const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
};
const fmt = (xs: number[]) => xs.map((x) => Math.round(x)).join(', ');
function report(name: string, xs: number[], loads: number[]) {
  const line = `[NFR] ${name}: n=${xs.length} p50=${Math.round(
    p95(
      xs
        .slice()
        .sort((a, b) => a - b)
        .slice(0, Math.ceil(xs.length / 2)),
    ),
  )} p95=${Math.round(p95(xs))}ms max=${Math.round(Math.max(...xs))} [${fmt(xs)}] load1=${loads.map((l) => l.toFixed(2)).join('/')}`;
  console.log(line);
  test.info().annotations.push({ type: 'perf', description: line });
}
type Cond = 'blk' | 'all' | 'empty' | 'grid' | 'nogrid';
/** CSP(unsafe-eval 금지) 때문에 조건은 이름으로 넘기고 페이지 안 함수에서 판단한다 */
function check(k: Cond): boolean {
  const ed = document.querySelector('[role=textbox][aria-label$="본문"]');
  const h2 = ed?.querySelector('h1,h2,h3,h4');
  if (k === 'blk') return !!h2 && (h2.textContent ?? '').includes('제목 블록 0');
  if (k === 'all') return !!ed && (ed.textContent ?? '').includes('문단 299 ');
  if (k === 'empty') return !!ed && !h2;
  if (k === 'grid')
    return (
      !!document.querySelector('[role=grid] [role=row][data-row-title="행0"]') &&
      document.querySelectorAll('[role=grid] [role=row][data-row-title]').length >= 10
    );
  return !document.querySelector('[role=grid]') && !!ed;
}
async function installCheck(page: Page) {
  await page.addInitScript(`window.__qa3check = ${check.toString()}`);
}
/** react-router 안에서 이동(앱 안 이동): pushState + popstate, 그 뒤 조건이 참이 되는 프레임까지 */
async function inApp(page: Page, path: string, cond: Cond) {
  return page.evaluate(
    async ([p, c]) => {
      const f = (window as any).__qa3check as (k: string) => boolean;
      const t0 = performance.now();
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
      await new Promise<void>((res) => {
        const tick = () => (f(c) ? res() : requestAnimationFrame(tick));
        tick();
      });
      return performance.now() - t0;
    },
    [path, cond] as const,
  );
}
const waitCond = (page: Page, cond: Cond) =>
  page
    .waitForFunction((c) => ((window as any).__qa3check?.(c) ? performance.now() : false), cond, {
      polling: 'raf',
      timeout: 30_000,
    })
    .then((h) => h.jsonValue() as Promise<number>);
/** 새로 고침 기준: 탐색 시작(timeOrigin)부터 조건이 참이 되는 첫 프레임 */
async function fullLoad(page: Page, url: string, cond: Cond) {
  await page.goto(url, { waitUntil: 'commit' });
  return waitCond(page, cond);
}

test('NFR-01 블록 300개 페이지 첫 화면 p95 — 새로 고침 기준·앱 안 이동(첫 방문·재방문)', async ({
  page,
}) => {
  redisCli('DEL', 'rl:login-ip:127.0.0.1');
  const blocks: Block[] = Array.from({ length: 300 }, (_, i) =>
    i % 25 === 0
      ? { type: 'heading', level: 2, parts: [`제목 블록 ${i}`] }
      : {
          type: 'paragraph',
          parts: [
            `문단 ${i} — 세아상역 성능 측정용 본문입니다. 한글과 English가 섞인 한 줄 텍스트.`,
          ],
        },
  );
  const pages: string[] = [];
  for (let k = 0; k < RUNS; k++) {
    const p = await createPage(owner, { teamspaceId: ts.id }, `300블록 ${k} ${uniq()}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, blocks);
    await until(
      async () =>
        ((await owner.call('GET', `/pages/${p.id}`)).body.contentJson?.content?.length ?? 0) >= 300,
      15_000,
      'saved 300',
    );
    d.destroy();
    pages.push(p.id);
  }
  const other = await createPage(owner, { teamspaceId: ts.id }, `빈 페이지 ${uniq()}`);
  await installCheck(page);
  await loginUi(page, 'lim.junho');
  // 첫 화면 = 제목 + 첫 블록이 그려진 프레임 (본문 편집기 안 첫 문단)
  const first: Cond = 'blk';
  const reload: number[] = [],
    reloadAll: number[] = [],
    nav: number[] = [],
    revisit: number[] = [];
  const loads: number[] = [];
  for (const id of pages) {
    loads.push(loadavg()[0]!);
    reload.push(await fullLoad(page, `${BASE_URL}p/${id}`, first));
    reloadAll.push(await waitCond(page, 'all'));
  }
  // 앱 안 이동: 빈 페이지 → 300블록 페이지(처음), 다시 빈 페이지 → 같은 페이지(재방문)
  await page.goto(`${BASE_URL}p/${other.id}`);
  await page.getByRole('textbox', { name: /본문$/ }).waitFor();
  const navLoads: number[] = [];
  for (const id of [...pages].reverse()) {
    navLoads.push(loadavg()[0]!);
    nav.push(await inApp(page, `${BASE_PATH}p/${id}`, first));
    await inApp(page, `${BASE_PATH}p/${other.id}`, 'empty');
    revisit.push(await inApp(page, `${BASE_PATH}p/${id}`, first));
    await inApp(page, `${BASE_PATH}p/${other.id}`, 'empty');
  }
  report('NFR-01 새로 고침 → 첫 블록', reload, loads);
  report('NFR-01 새로 고침 → 300블록 모두 DOM', reloadAll, loads);
  report('NFR-01 앱 안 이동(첫 방문) → 첫 블록', nav, navLoads);
  report('NFR-01 앱 안 이동(재방문) → 첫 블록', revisit, navLoads);
  expect.soft(p95(reload), '새로 고침 첫 화면 p95 ≤ 800ms').toBeLessThanOrEqual(800);
  expect.soft(p95(nav), '앱 안 첫 방문 p95 ≤ 800ms').toBeLessThanOrEqual(800);
  expect.soft(p95(revisit), '재방문 p95 ≤ 300ms').toBeLessThanOrEqual(300);
});

test('NFR-05 DB-03 행 5,000개 표 첫 화면 p95 1초 — 새로 고침·앱 안 이동, 스크롤 프레임', async ({
  page,
}) => {
  const csv = `이름,번호,분류,메모\n${Array.from({ length: 5_000 }, (_, i) => `행${i},${i},${['가', '나', '다'][i % 3]},메모 ${i}`).join('\n')}\n`;
  const up = await owner.ctx.fetch(`${API}/databases/csv-uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'text/csv' },
    data: Buffer.from(csv),
  });
  expect(up.status()).toBe(201);
  const pv = await up.json();
  const imp = await owner.call('POST', '/databases/import', {
    teamspaceId: ts.id,
    title: `5천행 ${uniq()}`,
    uploadId: pv.uploadId,
    titleIndex: 0,
    columns: [
      { index: 1, name: '번호', type: 'number' },
      { index: 2, name: '분류', type: 'select' },
      { index: 3, name: '메모', type: 'text' },
    ],
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const dbId = imp.body.databaseId;
  expect((await owner.call('GET', `/databases/${dbId}`)).body.rowCount).toBe(5_000);
  const other = await createPage(owner, { teamspaceId: ts.id }, `빈 ${uniq()}`);
  await installCheck(page);
  await loginUi(page, 'lim.junho');
  const first: Cond = 'grid';
  const reload: number[] = [],
    nav: number[] = [];
  const loads: number[] = [];
  for (let k = 0; k < RUNS; k++) {
    loads.push(loadavg()[0]!);
    reload.push(await fullLoad(page, `${BASE_URL}p/${dbId}`, first));
  }
  await page.goto(`${BASE_URL}p/${other.id}`);
  await page.getByRole('textbox', { name: /본문$/ }).waitFor();
  for (let k = 0; k < RUNS; k++) {
    nav.push(await inApp(page, `${BASE_PATH}p/${dbId}`, first));
    await inApp(page, `${BASE_PATH}p/${other.id}`, 'nogrid');
  }
  report('NFR-05 새로 고침 → 표 첫 화면', reload, loads);
  report('NFR-05 앱 안 이동 → 표 첫 화면', nav, loads);
  // 스크롤 끊김: 표 안을 3초 동안 스크롤하며 프레임 간격(긴 프레임 > 50ms 수)
  await inApp(page, `${BASE_PATH}p/${dbId}`, first);
  const frames = await page.evaluate(async () => {
    const sc = document.querySelector('[role=grid]')!.parentElement!;
    const gaps: number[] = [];
    let last = performance.now();
    const t0 = last;
    await new Promise<void>((res) => {
      const tick = () => {
        const now = performance.now();
        gaps.push(now - last);
        last = now;
        sc.scrollTop += 120;
        if (now - t0 < 3_000) requestAnimationFrame(tick);
        else res();
      };
      requestAnimationFrame(tick);
    });
    return {
      n: gaps.length,
      long: gaps.filter((g) => g > 50).length,
      max: Math.max(...gaps),
      rows: document.querySelectorAll('[role=grid] [role=row][data-row-title]').length,
      top: sc.scrollTop,
    };
  });
  console.log(
    `[NFR] NFR-05 스크롤 3초: 프레임 ${frames.n}개, 50ms 넘는 프레임 ${frames.long}개, 최대 ${Math.round(frames.max)}ms, 그려진 행 ${frames.rows}, scrollTop ${frames.top}`,
  );
  test.info().annotations.push({ type: 'perf', description: JSON.stringify(frames) });
  expect.soft(p95(reload), '새로 고침 p95 ≤ 1000ms').toBeLessThanOrEqual(1_000);
  expect.soft(p95(nav), '앱 안 이동 p95 ≤ 1000ms').toBeLessThanOrEqual(1_000);
});
