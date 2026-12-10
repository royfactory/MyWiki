import type { Browser, Page } from '@playwright/test';
import {
  API,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { body, saveStatus, stored, textOf } from '../support/editor';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { openRt, sleep, until } from '../support/realtime';

// QA 4차 — QA 2·3차 수정 재확인 중 기존 스펙이 느슨하게(soft·긴 timeout·관찰만) 보던 것을 엄격하게 다시 본다.
// COL-03·RT-05 오프라인 감지 3초, COL-03 권한 잃은 오프라인 변경(접근 불가까지), PAGE-01 제목 포커스(반복),
// PERM-03 트리 자물쇠 이름, NOTI-04 웹 탭 제목, RT-03(B12) 프록시 경유 재전송 1,000건, DB-08 job_done csv_import
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 오성민 — 이 파일의 팀스페이스 소유자
let ed: Session; // 한유나 — 멤버(편집)
let vw: Session; // 권나리 — 알림·재전송 수신자
test.beforeAll(async () => {
  owner = await loginApi('oh.sungmin');
  ed = await loginApi('han.yuna');
  vw = await loginApi('kwon.nari');
});
test.afterAll(async () => {
  for (const s of [owner, ed, vw]) await s?.dispose();
});

async function open(browser: Browser, handle: string, path: string) {
  const ctx = await browser.newContext({
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await ctx.newPage();
  await loginUi(page, handle, path);
  return { ctx, page };
}
const nav = (p: Page) => p.getByRole('navigation', { name: '사이드바' });

test.describe('COL-03 · RT-05 오프라인 감지', () => {
  test('COL-03 RT-05 context.setOffline 후 3초 안에 저장 상태 "오프라인"·상단 "연결 중…", 온라인이 되면 저장됨', async ({
    browser,
  }) => {
    const ts = await createTeamspace(owner, {
      name: `QA4 오프라인 ${uniq()}`,
      visibility: 'closed',
    });
    const p = await createPage(owner, { teamspaceId: ts.id }, `오프감지 ${uniq()}`);
    const A = await open(browser, 'oh.sungmin', `p/${p.id}`);
    await expect(saveStatus(A.page).getByText('저장됨')).toBeVisible();
    const t0 = Date.now();
    await A.ctx.setOffline(true);
    await expect(
      saveStatus(A.page)
        .getByText(/오프라인/)
        .first(),
    ).toBeVisible({ timeout: 3_000 });
    const tSave = Date.now() - t0;
    await body(A.page).click();
    await A.page.keyboard.type('오프라인 글');
    await expect(
      saveStatus(A.page)
        .getByText(/오프라인 — 변경 \d+개 대기/)
        .first(),
    ).toBeVisible({ timeout: 3_000 });
    // RT-05 상단 배너("연결 중…")는 끊긴 지 3초가 넘으면 — 끊긴 뒤 6초 안(3초 + 여유 3초)
    await expect(A.page.getByText('연결 중…').first()).toBeVisible({
      timeout: Math.max(1, 6_000 - (Date.now() - t0)),
    });
    const tBanner = Date.now() - t0;
    test.info().annotations.push({
      type: 'metric',
      description: `오프라인 → 저장 상태 ${tSave}ms, 연결 중… ${tBanner}ms`,
    });
    await A.ctx.setOffline(false);
    await expect(saveStatus(A.page).getByText('저장됨').first()).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => textOf(await stored(owner, p.id)), { timeout: 10_000 })
      .toContain('오프라인 글');
    await A.ctx.close();
  });
});

test.describe('COL-03 · COL-07 권한을 잃은 오프라인 변경 (브라우저)', () => {
  test.describe.configure({ timeout: 120_000 });
  test('COL-03 오프라인 사이 볼 권한까지 잃으면 병합하지 않고 "권한이 바뀌어…" 안내 + 내용 복사(클립보드에 오프라인 글), 접근 불가 화면', async ({
    browser,
  }) => {
    const ts = await createTeamspace(owner, {
      name: `QA4 잃음 ${uniq()}`,
      visibility: 'closed',
      memberRole: 'edit',
    });
    await owner.call('POST', `/teamspaces/${ts.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('han.yuna') }],
    });
    const p = await createPage(owner, { teamspaceId: ts.id }, `잃는 ${uniq()}`);
    const B = await open(browser, 'han.yuna', `p/${p.id}`);
    try {
      await expect(saveStatus(B.page).getByText('저장됨')).toBeVisible();
      await B.ctx.setOffline(true);
      await expect(
        saveStatus(B.page)
          .getByText(/오프라인/)
          .first(),
      ).toBeVisible({ timeout: 3_000 });
      await body(B.page).click();
      await B.page.keyboard.type('병합되면 안 되는 오프라인 글');
      expect(
        (await owner.call('DELETE', `/teamspaces/${ts.id}/members/${uid('han.yuna')}`)).status,
      ).toBeLessThan(300);
      await B.ctx.setOffline(false);
      await expect(
        B.page.getByText(/권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다/),
      ).toBeVisible({ timeout: 20_000 });
      await B.page.getByRole('button', { name: '내용 복사' }).click();
      const clip = await B.page.evaluate(() => navigator.clipboard.readText());
      expect(clip).toContain('병합되면 안 되는 오프라인 글');
      await expect(
        B.page.getByRole('heading', {
          name: /접근 권한이 없습니다|페이지가 없거나 접근 권한이 없습니다/,
        }),
      ).toBeVisible({ timeout: 5_000 });
      await sleep(3_000);
      expect(textOf(await stored(owner, p.id))).not.toContain('병합되면');
    } finally {
      await B.ctx.close();
    }
  });
});

test.describe('PAGE-01 · PERM-03 화면', () => {
  test('PAGE-01 사이드바 +로 새 페이지를 3번 만들어도 매번 제목에 포커스(엄격)', async ({
    page,
  }) => {
    const ts = await createTeamspace(owner, { name: `QA4 포커스 ${uniq()}`, visibility: 'closed' });
    await createPage(owner, { teamspaceId: ts.id }, '기존');
    await loginUi(page, 'oh.sungmin');
    const tree = nav(page).getByRole('tree', { name: '팀스페이스' });
    for (let i = 0; i < 3; i++) {
      const created = page.waitForResponse(
        (r) => r.url().endsWith('/api/v1/pages') && r.request().method() === 'POST',
      );
      await tree
        .getByRole('treeitem', { name: ts.name, exact: true })
        .getByRole('button', { name: `새 페이지: ${ts.name}` })
        .click();
      const id = (await (await created).json()).page.id;
      await expect(page).toHaveURL(new RegExp(`/p/${id}$`));
      const title = page.getByRole('textbox', { name: '페이지 제목' });
      await expect(title, `${i + 1}번째 새 페이지 제목 포커스`).toBeFocused();
      await page.keyboard.type(`포커스 ${i}`);
      await expect(title).toHaveText(`포커스 ${i}`);
    }
  });

  test('PERM-03 사이드바 트리에서 상속 끊긴 페이지 항목 이름에 "(제한된 페이지)"(자물쇠 스크린리더 이름)', async ({
    page,
  }) => {
    const ts = await createTeamspace(owner, { name: `QA4 자물쇠 ${uniq()}`, visibility: 'closed' });
    const top = await createPage(owner, { teamspaceId: ts.id }, `상위 ${uniq()}`);
    const child = await createPage(owner, { parentId: top.id }, `제한 ${uniq()}`);
    expect((await owner.call('PUT', `/pages/${child.id}/inherit`, { inherit: false })).status).toBe(
      200,
    );
    await loginUi(page, 'oh.sungmin', `p/${child.id}`);
    await expect(
      nav(page).getByRole('treeitem', { name: `${child.title} (제한된 페이지)` }),
    ).toBeVisible();
    await expect(nav(page).getByRole('treeitem', { name: top.title, exact: true })).toBeVisible();
  });
});

test.describe('NOTI-04 웹 탭 제목', () => {
  test('NOTI-04 웹은 탭 제목(document.title)에 안 읽은 알림 수 "(N) …", 새로 고치지 않아도 실시간', async ({
    page,
  }) => {
    const ts = await createTeamspace(owner, { name: `QA4 탭제목 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(owner, { teamspaceId: ts.id }, `탭제목 ${uniq()}`);
    await vw.call('POST', '/notifications/read', { all: true });
    await loginUi(page, 'kwon.nari');
    await expect.poll(() => page.title()).not.toMatch(/^\(\d+\) /);
    const t0 = Date.now();
    const g = await owner.call('POST', `/pages/${p.id}/grants`, {
      subjectType: 'user',
      subjectId: uid('kwon.nari'),
      role: 'view',
    });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    await expect.poll(() => page.title(), { timeout: 5_000 }).toMatch(/^\(1\) .*세아리브로/);
    test.info().annotations.push({
      type: 'metric',
      description: `공유 → 탭 제목 ${Date.now() - t0}ms · ${await page.title()}`,
    });
    await vw.call('POST', '/notifications/read', { all: true });
    await expect.poll(() => page.title(), { timeout: 5_000 }).not.toMatch(/^\(\d+\) /);
  });
});

test.describe('RT-03 재전송 (QA2 B12, 프록시 경유)', () => {
  test('RT-03 B12 서로 다른 페이지 이벤트 1,000건 재전송이 1초 안에 끝나고(ready까지), 볼 수 없는 500건은 거른다', async () => {
    test.setTimeout(300_000);
    const openTs = await createTeamspace(owner, {
      name: `QA4 재전송공개 ${uniq()}`,
      visibility: 'open',
      nonmemberRole: 'view',
    });
    const closedTs = await createTeamspace(owner, {
      name: `QA4 재전송비공개 ${uniq()}`,
      visibility: 'closed',
    });
    const start = Number(psql(`SELECT coalesce(max(seq),0) FROM events`));
    const mk = async (tsId: string, n: number) => {
      const ids: string[] = [];
      for (let i = 0; i < n; i += 10) {
        const batch = await Promise.all(
          Array.from({ length: Math.min(10, n - i) }, (_, k) =>
            createPage(owner, { teamspaceId: tsId }, `재전송 ${i + k}`),
          ),
        );
        ids.push(...batch.map((b) => b.id));
      }
      return ids;
    };
    const visible = await mk(openTs.id, 500);
    await mk(closedTs.id, 500);
    const total = Number(psql(`SELECT count(*) FROM events WHERE seq > ${start}`));
    test.info().annotations.push({ type: 'note', description: `커서 뒤 이벤트 ${total}건` });
    expect(total).toBeGreaterThanOrEqual(1_000);
    const runs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const keys = redisCli('--scan', '--pattern', 'perm:role:*').split('\n').filter(Boolean);
      if (keys.length) redisCli('DEL', ...keys);
      const t0 = Date.now();
      const rt = await openRt(vw, start, 30_000);
      runs.push(Date.now() - t0);
      const got = new Set(rt.events.map((e) => (e.data?.page?.id ?? e.data?.pageId) as string));
      rt.close();
      for (const id of visible) expect(got.has(id), `보이는 페이지 이벤트 ${id}`).toBe(true);
      expect(rt.events.length).toBeLessThan(total);
    }
    test.info().annotations.push({
      type: 'metric',
      description: `재전송 ${total}건(티켓 포함) ${runs.join(', ')}ms`,
    });
    expect(Math.min(...runs)).toBeLessThan(1_000);
    expect(Math.max(...runs)).toBeLessThan(1_500);
  });
});

test.describe('DB-08 큰 CSV 완료 알림', () => {
  test('DB-08 1만 행 넘는 CSV 가져오기 완료 → 알림함 job_done(jobKind csv_import, done)과 화면 "CSV 가져오기를 마쳤습니다"', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const ts = await createTeamspace(owner, { name: `QA4 CSV ${uniq()}`, visibility: 'closed' });
    const csv = `이름,번호\n${Array.from({ length: 10_001 }, (_, i) => `행${i},${i}`).join('\n')}\n`;
    const res = await owner.ctx.fetch(`${API}/databases/csv-uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'text/csv' },
      data: Buffer.from(csv, 'utf8'),
    });
    expect(res.status()).toBeLessThan(300);
    const up = await res.json();
    await owner.call('POST', '/notifications/read', { all: true });
    const imp = await owner.call('POST', '/databases/import', {
      teamspaceId: ts.id,
      title: `큰CSV ${uniq()}`,
      uploadId: up.uploadId,
      titleIndex: 0,
      columns: [{ index: 1, name: '번호', type: 'number' }],
    });
    expect(imp.body.mode).toBe('job');
    let n: any;
    await until(
      async () => {
        const items = (await owner.call('GET', '/notifications?limit=50')).body.items as any[];
        n = items.find((x) => x.type === 'job_done' && x.data?.jobId === imp.body.jobId);
        return !!n;
      },
      240_000,
      'job_done',
    );
    expect(n.data).toMatchObject({ jobKind: 'csv_import', jobStatus: 'done' });
    await loginUi(page, 'oh.sungmin', 'inbox');
    await expect(
      page.getByRole('main').getByText('CSV 가져오기를 마쳤습니다').first(),
    ).toBeVisible();
  });
});
