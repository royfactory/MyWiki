import type { Browser, Page } from '@playwright/test';
import {
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  teamspaceByName,
  uniq,
  type Session,
} from '../support/api';
import { expect, psql, test } from '../support/fixtures';
import { openRt, until } from '../support/realtime';

// PAGE-01 ~ PAGE-07

const uid = (handle: string) => psql(`SELECT id FROM users WHERE email='${email(handle)}'`);
const seedPage = (title: string) =>
  psql(
    `SELECT id FROM pages WHERE title='${title}' AND deleted_at IS NULL ORDER BY created_at LIMIT 1`,
  );
const nav = (page: Page) => page.getByRole('navigation', { name: '사이드바' });
const tsTree = (page: Page) => nav(page).getByRole('tree', { name: '팀스페이스' });
const item = (scope: ReturnType<typeof tsTree>, name: string) =>
  scope.getByRole('treeitem', { name, exact: true });
async function expand(scope: ReturnType<typeof tsTree>, name: string) {
  const it = item(scope, name);
  // 자기 행(.tree-row)의 토글만 누른다(하위 행의 버튼을 잘못 누르지 않게)
  const btn = it.locator('.tree-row').first().getByRole('button', { name: '펼치기' });
  await expect(async () => {
    if ((await it.getAttribute('aria-expanded')) !== 'true') await btn.click({ timeout: 1_000 });
    await expect(it).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 8_000 });
}
async function newCtx(browser: Browser) {
  const ctx = await browser.newContext({
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  return { ctx, page: await ctx.newPage() };
}

let park: Session; // 생산관리 소유자
let choi: Session; // 생산관리 멤버(edit)
let kang: Session; // 영업 멤버(생산관리 비멤버 → view)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  park = await loginApi('park.minsu');
  choi = await loginApi('choi.jiwon');
  kang = await loginApi('kang.dongwook');
  ts = await teamspaceByName(park, '생산관리');
});
test.afterAll(async () => {
  for (const s of [park, choi, kang]) await s?.dispose();
});

test.describe('PAGE-01 페이지 생성', () => {
  test('PAGE-01 사이드바 + 로 만들면 제목에 포커스, 빈 제목은 "제목 없음", 다른 사용자 사이드바에 1초 안에 나타난다', async ({
    page,
    browser,
  }) => {
    // 시드 팀스페이스는 테스트가 만든 페이지가 200개를 넘어 새 항목이 "더 보기" 뒤로 갈 수 있다 → 빈 팀스페이스에서 잰다
    const fresh = await createTeamspace(park, { name: `생성RT ${uniq()}`, visibility: 'open' });
    await park.call('POST', `/teamspaces/${fresh.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('choi.jiwon') }],
    });
    await createPage(park, { teamspaceId: fresh.id }, '기존 페이지');
    const b = await newCtx(browser);
    await loginUi(b.page, 'choi.jiwon');
    await expand(tsTree(b.page), fresh.name);
    await loginUi(page, 'park.minsu');
    const created = page.waitForResponse(
      (r) => r.url().endsWith('/api/v1/pages') && r.request().method() === 'POST',
    );
    await item(tsTree(page), fresh.name)
      .getByRole('button', { name: `새 페이지: ${fresh.name}` })
      .click();
    const res = await created;
    const t0 = Date.now();
    // 다른 사용자(최지원) 사이드바 — 먼저 잰다
    await expect(
      item(tsTree(b.page), fresh.name).getByRole('treeitem', { name: '제목 없음' }),
    ).toBeVisible({ timeout: 10_000 });
    const appear = Date.now() - t0;
    test
      .info()
      .annotations.push({ type: 'metric', description: `생성 → 다른 사용자 사이드바 ${appear}ms` });
    expect(appear).toBeLessThan(1_000);
    const newId = (await res.json()).page.id;
    await expect(page).toHaveURL(new RegExp(`/p/${newId}$`));
    const title = page.getByRole('textbox', { name: '페이지 제목' });
    await expect(title).toHaveAttribute('placeholder', '제목 없음');
    await expect.soft(title, '새 페이지는 제목에 포커스').toBeFocused();
    // 만든 사람은 편집 중인 상태(본문 편집 가능)
    await expect(page.getByRole('textbox', { name: /본문$/ })).toHaveAttribute(
      'contenteditable',
      'true',
    );
    await b.ctx.close();
  });

  test('PAGE-01 페이지 메뉴 "안에 새 페이지"와 본문 /page(하위 페이지)로 하위 페이지를 만든다', async ({
    page,
  }) => {
    const parent = await createPage(park, { teamspaceId: ts.id }, `부모 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${parent.id}`);
    const row = item(tsTree(page), parent.title);
    await row.hover();
    await row.getByRole('button', { name: `페이지 메뉴: ${parent.title}` }).click();
    await page.getByRole('menuitem', { name: '안에 새 페이지' }).click();
    await expect(page).not.toHaveURL(new RegExp(`/p/${parent.id}$`));
    await expect
      .poll(
        async () =>
          (await park.call('GET', `/teamspaces/${ts.id}/tree?parentId=${parent.id}`)).body.items
            .length,
      )
      .toBe(1);
    // 본문 /page
    await page.goto(`${BASE_URL}p/${parent.id}`);
    const body = page.getByRole('textbox', { name: /본문$/ });
    await body.click();
    await page.keyboard.type('/page');
    await page
      .getByRole('option', { name: /^하위 페이지/ })
      .first()
      .click();
    await expect
      .poll(
        async () =>
          (await park.call('GET', `/teamspaces/${ts.id}/tree?parentId=${parent.id}`)).body.items
            .length,
      )
      .toBe(2);
  });

  test('PAGE-01 부모에 편집 이상이어야 하위 페이지, 팀스페이스 최상위는 멤버만 만든다', async () => {
    const parent = await createPage(park, { teamspaceId: ts.id }, `권한부모 ${uniq()}`);
    // 비멤버(view)
    expect((await kang.call('GET', `/pages/${parent.id}`)).body.myRole).toBe('view');
    const r1 = await kang.call('POST', '/pages', { parentId: parent.id, title: 'x' });
    expect(r1.status).toBeGreaterThanOrEqual(400);
    const r2 = await kang.call('POST', '/pages', { teamspaceId: ts.id, title: 'x' });
    expect(r2.status).toBeGreaterThanOrEqual(400);
    // 멤버(edit)
    expect(
      (await choi.call('POST', '/pages', { parentId: parent.id, title: '멤버 하위' })).status,
    ).toBeLessThan(300);
    expect(
      (await choi.call('POST', '/pages', { teamspaceId: ts.id, title: `멤버 최상위 ${uniq()}` }))
        .status,
    ).toBeLessThan(300);
    // 개인 공간
    expect(
      (await kang.call('POST', '/pages', { private: true, title: '내 페이지' })).status,
    ).toBeLessThan(300);
  });
});

test.describe('PAGE-02 제목 · 아이콘 · 커버', () => {
  test('PAGE-02 제목 변경이 다른 사용자의 사이드바·이동 경로·탭 제목에 실시간 반영된다', async ({
    page,
    browser,
  }) => {
    const parent = await createPage(park, { teamspaceId: ts.id }, `제목부모 ${uniq()}`);
    const child = await createPage(park, { parentId: parent.id }, `제목자식 ${uniq()}`);
    const b = await newCtx(browser);
    await loginUi(b.page, 'choi.jiwon', `p/${child.id}`);
    await expect(item(tsTree(b.page), parent.title)).toBeVisible();
    await loginUi(page, 'park.minsu', `p/${parent.id}`);
    const title = page.getByRole('textbox', { name: '페이지 제목' });
    await title.click();
    await page.keyboard.press('End');
    const suffix = ' 바뀜';
    await page.keyboard.type(suffix);
    const newTitle = parent.title + suffix;
    const t0 = Date.now();
    await expect(item(tsTree(b.page), newTitle)).toBeVisible({ timeout: 5_000 });
    test.info().annotations.push({
      type: 'metric',
      description: `제목 → 다른 사용자 사이드바 ${Date.now() - t0}ms(입력 끝 기준)`,
    });
    await expect(b.page.getByRole('navigation', { name: '이동 경로' })).toContainText(newTitle);
    // 내 탭 제목
    await expect(page).toHaveTitle(new RegExp(newTitle));
    await expect
      .poll(async () => (await park.call('GET', `/pages/${parent.id}`)).body.title)
      .toBe(newTitle);
    await b.ctx.close();
  });

  test('PAGE-02 제목은 최대 200자', async ({ page }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, '');
    expect(
      (await park.call('POST', '/pages', { teamspaceId: ts.id, title: 'x'.repeat(201) })).status,
    ).toBe(400);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    const title = page.getByRole('textbox', { name: '페이지 제목' });
    await title.click();
    await page.keyboard.insertText('가'.repeat(230));
    await expect
      .poll(async () => (await park.call('GET', `/pages/${p.id}`)).body.title.length, {
        timeout: 8_000,
      })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await park.call('GET', `/pages/${p.id}`)).body.title.length, {
        timeout: 8_000,
      })
      .toBe(200);
  });

  test('PAGE-02 아이콘(이모지)·커버(기본 그라데이션)를 바꾸고 없앤다', async ({ page }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `꾸미기 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await page.getByRole('article').hover();
    await page.getByRole('button', { name: '아이콘', exact: true }).click();
    const picker = page
      .getByRole('dialog', { name: '페이지 아이콘' })
      .or(page.getByRole('listbox', { name: '페이지 아이콘' }));
    await expect(picker).toBeVisible();
    await picker
      .getByRole('button')
      .or(picker.getByRole('option'))
      .filter({ hasText: /\p{Extended_Pictographic}/u })
      .first()
      .click();
    await expect
      .poll(async () => (await park.call('GET', `/pages/${p.id}`)).body.icon?.type)
      .toBe('emoji');
    await page.keyboard.press('Escape');
    await page.getByRole('article').hover();
    await page.getByRole('button', { name: '커버', exact: true }).click();
    await expect
      .poll(async () => (await park.call('GET', `/pages/${p.id}`)).body.cover?.type)
      .toBe('preset');
    // 업로드 이미지 아이콘도 계약상 허용(파일 ID 검증)
    const bad = await park.call('PATCH', `/pages/${p.id}`, {
      icon: { type: 'file', fileId: '00000000-0000-7000-8000-000000000000' },
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await park.call('PATCH', `/pages/${p.id}`, { icon: null, cover: null })).status).toBe(
      200,
    );
  });
});

test.describe('PAGE-03 페이지 트리', () => {
  test('PAGE-03 사이드바 섹션 순서: 검색 · 홈 · 알림함 · 즐겨찾기 · 팀스페이스 · 개인 공간 · 템플릿 · 휴지통', async ({
    page,
  }) => {
    await loginUi(page, 'park.minsu');
    const labels = await nav(page).evaluate((el) => {
      const want = [
        '검색',
        '홈',
        '알림함',
        '즐겨찾기',
        '팀스페이스',
        '개인 공간',
        '템플릿',
        '휴지통',
      ];
      const found: Array<[string, number]> = [];
      const all = Array.from(el.querySelectorAll('button, a, h2'));
      for (const w of want) {
        const i = all.findIndex((n) => (n.textContent ?? '').trim().startsWith(w));
        found.push([w, i]);
      }
      return found;
    });
    const idx = labels.map(([, i]) => i);
    expect(
      idx.every((i) => i >= 0),
      JSON.stringify(labels),
    ).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  test('PAGE-03 펼칠 때 자식을 불러오고(한 번에 200개 + 더 보기), 펼침 상태는 새로 고쳐도 남는다', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const parent = await createPage(park, { teamspaceId: ts.id }, `많은자식 ${uniq()}`);
    for (let i = 0; i < 205; i++)
      await park.call('POST', '/pages', {
        parentId: parent.id,
        title: `자식 ${String(i).padStart(3, '0')}`,
      });
    await loginUi(page, 'park.minsu');
    await expand(tsTree(page), '생산관리');
    const reqs: string[] = [];
    page.on('request', (r) => r.url().includes(`parentId=${parent.id}`) && reqs.push(r.url()));
    const row = item(tsTree(page), parent.title);
    await expect(row).toBeVisible();
    expect(reqs).toHaveLength(0); // 펼치기 전에는 부르지 않음
    await row.getByRole('button', { name: '펼치기' }).first().click();
    const group = row.getByRole('group').first();
    await expect(group.getByRole('treeitem')).toHaveCount(200);
    expect(reqs.length).toBeGreaterThanOrEqual(1);
    await group.getByRole('button', { name: '더 보기' }).click();
    await expect(group.getByRole('treeitem')).toHaveCount(205);
    await page.reload();
    await expect(item(tsTree(page), parent.title)).toHaveAttribute('aria-expanded', 'true');
    // 다른 기기(새 컨텍스트)에서는 기본 접힘 → 기기별
  });

  test('PAGE-03 볼 수 없는 페이지는 트리에 없고, 볼 수 없는 부모 아래 공유받은 페이지는 "공유받은 페이지"에 나타난다', async ({
    page,
  }) => {
    const admin = await loginApi('admin');
    const sched = seedPage('2026 평가 일정');
    const restricted = seedPage('인사 평가 기준 (제한)');
    const hr = seedPage('인사');
    const ga = await teamspaceByName(admin, '경영지원');
    const g = await admin.call('POST', `/pages/${sched}/grants`, {
      subjectType: 'user',
      subjectId: uid('park.minsu'),
      role: 'view',
    });
    expect(g.status).toBeLessThan(300);
    try {
      // API: 트리에 제한 페이지 없음
      const kids = (
        await park.call('GET', `/teamspaces/${ga.id}/tree?parentId=${hr}`)
      ).body.items.map((x: any) => x.id);
      expect(kids).not.toContain(restricted);
      expect(
        (await park.call('GET', `/teamspaces/${ga.id}/tree?parentId=${restricted}`)).status,
      ).toBe(404);
      const shared = (await park.call('GET', '/shared-with-me')).body.items.map((x: any) => x.id);
      expect(shared).toContain(sched);
      // UI
      await loginUi(page, 'park.minsu');
      await expand(tsTree(page), '경영지원');
      // '인사'의 자식은 제한 페이지뿐 → 박민수에게는 펼칠 자식이 없다
      await expect(item(tsTree(page), '인사')).toBeVisible();
      await expect(item(tsTree(page), '인사')).not.toHaveAttribute('aria-expanded', /.+/);
      await expect(tsTree(page)).not.toContainText('인사 평가 기준');
      const sharedSec = nav(page).getByRole('region', { name: '공유받은 페이지' });
      await expect(sharedSec.getByText('2026 평가 일정')).toBeVisible();
    } finally {
      const acc = (await admin.call('GET', `/pages/${sched}/access`)).body;
      const grant = JSON.stringify(acc).match(/"id":"([0-9a-f-]{36})"[^}]*?"role":"view"/);
      for (const e of acc.entries ?? [])
        if (e.subject?.id === uid('park.minsu') && e.source?.type === 'direct')
          await admin.call('DELETE', `/pages/${sched}/grants/${e.source.grantId}`);
      void grant;
      await admin.dispose();
    }
  });

  test('PAGE-03 현재 페이지가 강조되고 경로가 자동으로 펼쳐진다, 호버 시 … 와 +', async ({
    page,
  }) => {
    const a = await createPage(park, { teamspaceId: ts.id }, `깊이A ${uniq()}`);
    const b = await createPage(park, { parentId: a.id }, `깊이B ${uniq()}`);
    const c = await createPage(park, { parentId: b.id }, `깊이C ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${c.id}`);
    await expect(item(tsTree(page), a.title)).toHaveAttribute('aria-expanded', 'true');
    await expect(item(tsTree(page), b.title)).toHaveAttribute('aria-expanded', 'true');
    await expect(item(tsTree(page), c.title)).toHaveAttribute('aria-selected', 'true');
    const row = item(tsTree(page), a.title);
    await row.hover();
    await expect(row.getByRole('button', { name: `페이지 메뉴: ${a.title}` })).toBeVisible();
    await expect(row.getByRole('button', { name: `안에 새 페이지: ${a.title}` })).toBeVisible();
  });
});

test.describe('PAGE-04 이동 · 정렬', () => {
  test('PAGE-04 사이드바에서 끌어 다른 부모 안으로 옮긴다(안쪽 드롭 표시)', async ({ page }) => {
    const src = await createPage(park, { teamspaceId: ts.id }, `끌기 ${uniq()}`);
    const dst = await createPage(park, { teamspaceId: ts.id }, `받기 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${dst.id}`);
    const s = item(tsTree(page), src.title);
    const d = item(tsTree(page), dst.title);
    await s.locator('.tree-row').first().dragTo(d.locator('.tree-row').first());
    await expect
      .poll(async () => (await park.call('GET', `/pages/${src.id}`)).body.parentId)
      .toBe(dst.id);
    await expect(d.getByRole('treeitem', { name: src.title })).toBeVisible();
  });

  test('PAGE-04 페이지 메뉴에 "이동"(검색해서 대상 선택)이 있다', async ({ page }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `메뉴이동 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '페이지 메뉴' })
      .click();
    await expect(page.getByRole('menuitem', { name: /^이동/ })).toBeVisible();
  });

  test('PAGE-04 이동 권한: 페이지 전체 권한 + 원래·새 부모 편집 이상, 자기 자신·하위로는 못 옮긴다', async () => {
    const a = await createPage(park, { teamspaceId: ts.id }, `이동A ${uniq()}`);
    const b = await createPage(park, { parentId: a.id }, `이동B ${uniq()}`);
    const target = await createPage(park, { teamspaceId: ts.id }, `이동T ${uniq()}`);
    // 멤버(edit)는 남의 페이지를 옮기지 못한다
    const byEditor = await choi.call('POST', `/pages/${b.id}/move`, { parentId: target.id });
    expect(byEditor.status).toBeGreaterThanOrEqual(400);
    // 비멤버(view)는 404/403
    expect(
      (await kang.call('POST', `/pages/${b.id}/move`, { parentId: target.id })).status,
    ).toBeGreaterThanOrEqual(400);
    // 새 부모에 편집 권한 없음(영업 팀스페이스 = park은 view)
    const sales = await teamspaceByName(park, '영업');
    const salesPage = seedPage('바이어 목록');
    expect((await park.call('GET', `/pages/${salesPage}`)).body.myRole).toBe('view');
    expect(
      (await park.call('POST', `/pages/${b.id}/move`, { parentId: salesPage })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await park.call('POST', `/pages/${b.id}/move`, { teamspaceId: sales.id })).status,
    ).toBeGreaterThanOrEqual(400);
    // 순환
    const self = await park.call('POST', `/pages/${a.id}/move`, { parentId: a.id });
    expect(self.body.error?.code).toBe('PAGE_MOVE_CYCLE');
    const cyc = await park.call('POST', `/pages/${a.id}/move`, { parentId: b.id });
    expect(cyc.body.error?.code).toBe('PAGE_MOVE_CYCLE');
    expect(
      (await park.call('GET', `/pages/${a.id}/move-preview?parentId=${b.id}`)).body,
    ).toMatchObject({ allowed: false, reason: 'cycle' });
    // 정상
    expect((await park.call('POST', `/pages/${b.id}/move`, { parentId: target.id })).status).toBe(
      200,
    );
  });

  test('PAGE-04 다른 팀스페이스로 옮기기 전에 "볼 수 있는 사람이 바뀝니다"와 늘어나는·줄어드는 수를 보여 준다', async ({
    page,
  }) => {
    const owner = await loginApi('seo.jihoo');
    const t1 = await createTeamspace(owner, { name: `출발 ${uniq()}`, visibility: 'open' });
    const t2 = await createTeamspace(owner, { name: `도착 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(owner, { teamspaceId: t1.id }, `건너가기 ${uniq()}`);
    const prev = (await owner.call('GET', `/pages/${p.id}/move-preview?teamspaceId=${t2.id}`)).body;
    expect(prev).toMatchObject({ allowed: true, crossTeamspace: true });
    expect(prev.lostViewers).toBeGreaterThan(0); // 공개 → 비공개
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    const tree = tsTree(page);
    await expect(item(tree, t2.name)).toBeVisible();
    await item(tree, p.title)
      .locator('> div')
      .first()
      .dragTo(item(tree, t2.name).locator('> div').first());
    const dlg = page.getByRole('dialog', { name: new RegExp(`['‘]${p.title}['’] 옮기기`) });
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('다른 팀스페이스로 옮겨집니다');
    await expect(dlg).toContainText(`${prev.lostViewers}명이 더 이상 볼 수 없게 됩니다.`);
    await dlg.getByRole('button', { name: '옮기기' }).click();
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.teamspaceId)
      .toBe(t2.id);
    // 상속 권한이 새 위치 기준: 비멤버 박민수는 더 못 본다
    expect((await park.call('GET', `/pages/${p.id}`)).status).toBe(404);
    await owner.dispose();
  });

  test('PAGE-04 두 사람이 같은 페이지를 동시에 옮기면 나중 요청이 이기고 양쪽 트리가 같은 결과', async ({
    page,
    browser,
  }) => {
    const p1 = await createPage(park, { teamspaceId: ts.id }, `동시P1 ${uniq()}`);
    const p2 = await createPage(park, { teamspaceId: ts.id }, `동시P2 ${uniq()}`);
    const x = await createPage(park, { teamspaceId: ts.id }, `동시X ${uniq()}`);
    // 둘 다 전체 권한이 있게: 최지원에게 직접 full 부여
    expect(
      (
        await park.call('POST', `/pages/${x.id}/grants`, {
          subjectType: 'user',
          subjectId: uid('choi.jiwon'),
          role: 'full',
        })
      ).status,
    ).toBeLessThan(300);
    const b = await newCtx(browser);
    await loginUi(page, 'park.minsu', `p/${p1.id}`);
    await loginUi(b.page, 'choi.jiwon', `p/${p2.id}`);
    for (const pg of [page, b.page]) {
      await expect(item(tsTree(pg), x.title)).toBeVisible();
    }
    const [r1, r2] = await Promise.all([
      park.call('POST', `/pages/${x.id}/move`, { parentId: p1.id }),
      (async () => {
        await new Promise((r) => setTimeout(r, 30));
        return choi.call('POST', `/pages/${x.id}/move`, { parentId: p2.id });
      })(),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const last = r2.body.seq > r1.body.seq ? p2 : p1;
    expect((await park.call('GET', `/pages/${x.id}`)).body.parentId).toBe(last.id);
    for (const pg of [page, b.page]) {
      await expand(tsTree(pg), last.title);
      await expect(
        item(tsTree(pg), last.title).getByRole('treeitem', { name: x.title }),
      ).toBeVisible();
      await expect(tsTree(pg).getByRole('treeitem', { name: x.title })).toHaveCount(1);
    }
    await b.ctx.close();
  });
});

test.describe('PAGE-05 복제 · 링크 · 잠금', () => {
  test('PAGE-05 복제: 하위 포함 여부, 제목 "(사본)", 직접 부여는 복사하지 않음', async () => {
    const src = await createPage(park, { teamspaceId: ts.id }, `원본 ${uniq()}`);
    await createPage(park, { parentId: src.id }, '원본 자식');
    await park.call('POST', `/pages/${src.id}/grants`, {
      subjectType: 'user',
      subjectId: uid('kang.dongwook'),
      role: 'edit',
    });
    const withKids = await park.call('POST', `/pages/${src.id}/duplicate`, {
      includeChildren: true,
    });
    expect(withKids.body).toMatchObject({ mode: 'sync', count: 2 });
    expect(withKids.body.treeItem.title).toBe(`${src.title} (사본)`);
    const noKids = await park.call('POST', `/pages/${src.id}/duplicate`, {
      includeChildren: false,
    });
    expect(noKids.body).toMatchObject({ mode: 'sync', count: 1 });
    // 강동욱은 원본에서는 edit, 사본에서는 상속(비멤버 view)만
    expect((await kang.call('GET', `/pages/${src.id}`)).body.myRole).toBe('edit');
    expect((await kang.call('GET', `/pages/${withKids.body.treeItem.id}`)).body.myRole).toBe(
      'view',
    );
  });

  test('PAGE-05 500페이지 초과 복제는 백그라운드 작업', async () => {
    test.setTimeout(240_000);
    const src = await createPage(park, { teamspaceId: ts.id }, `대량 ${uniq()}`);
    for (let i = 0; i < 500; i++)
      await park.call('POST', '/pages', { parentId: src.id, title: `c${i}` });
    const r = await park.call('POST', `/pages/${src.id}/duplicate`, { includeChildren: true });
    expect(r.body).toMatchObject({ mode: 'async', count: 501 });
    await until(
      async () => {
        const t = (await park.call('GET', `/teamspaces/${ts.id}/tree`)).body.items.find(
          (x: any) => x.title === `${src.title} (사본)`,
        );
        return !!t;
      },
      120_000,
      'async duplicate',
    );
  });

  test('PAGE-05 링크 복사는 /<base>/p/<pageId>, 권한 없는 사람이 열면 접근 요청 화면', async ({
    page,
    browser,
  }) => {
    const closed = await createTeamspace(park, { name: `링크 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(park, { teamspaceId: closed.id }, `링크 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '페이지 메뉴' })
      .click();
    await page.getByRole('menuitem', { name: '링크 복사' }).click();
    await expect(page.getByText('링크를 복사했습니다.')).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toBe(`${BASE_URL}p/${p.id}`);
    const b = await newCtx(browser);
    await loginUi(b.page, 'kang.dongwook');
    await b.page.goto(link);
    await expect(
      b.page.getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeVisible();
    await expect(b.page.getByRole('button', { name: '접근 요청' })).toBeVisible();
    await expect(b.page.getByText(p.title)).toHaveCount(0);
    await b.ctx.close();
  });

  test('PAGE-05 잠금: 전체 권한자가 잠그면 본문·제목 편집이 막히고, 편집자는 잠그거나 풀지 못한다', async ({
    page,
  }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `잠금 ${uniq()}`);
    expect(
      (await choi.call('PATCH', `/pages/${p.id}`, { locked: true })).status,
    ).toBeGreaterThanOrEqual(400);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '페이지 메뉴' })
      .click();
    await page.getByRole('menuitem', { name: '페이지 잠금' }).click();
    await expect(page.getByText(/박민수님이 .+에 잠금/)).toBeVisible();
    await expect(page.getByRole('textbox', { name: /본문$/ })).toHaveAttribute(
      'contenteditable',
      'false',
    );
    await expect(page.getByRole('textbox', { name: '페이지 제목' })).not.toBeEditable();
    // 편집자 화면: 안내 + 읽기 전용
    const ed = await page.context().browser()!.newContext({ timezoneId: 'Asia/Seoul' });
    const edPage = await ed.newPage();
    await loginUi(edPage, 'choi.jiwon', `p/${p.id}`);
    await expect(edPage.getByText(/박민수님이 .+에 잠금/)).toBeVisible();
    await expect(edPage.getByRole('textbox', { name: /본문$/ })).toHaveAttribute(
      'contenteditable',
      'false',
    );
    await expect(edPage.getByRole('textbox', { name: '페이지 제목' })).not.toBeEditable();
    await ed.close();
    expect((await choi.call('POST', '/collab/tickets', { pageId: p.id })).body.readOnly).toBe(true);
    expect(
      (await choi.call('PATCH', `/pages/${p.id}`, { locked: false })).status,
    ).toBeGreaterThanOrEqual(400);
    // 댓글은 가능(M2 댓글 API)
    const c = await choi.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '잠긴 페이지 댓글' }] }],
      },
    });
    test.info().annotations.push({
      type: 'note',
      description: `잠긴 페이지 댓글 응답 ${c.status} ${JSON.stringify(c.body).slice(0, 200)}`,
    });
    expect(c.status).toBeLessThan(300);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '페이지 메뉴' })
      .click();
    await page.getByRole('menuitem', { name: '잠금 해제' }).click();
    await expect(page.getByRole('textbox', { name: /본문$/ })).toHaveAttribute(
      'contenteditable',
      'true',
    );
  });
});

test.describe('PAGE-06 이동 경로 · 페이지 정보', () => {
  test('PAGE-06 이동 경로: 팀스페이스 › 상위 › 현재, 4단계 넘으면 가운데를 … 메뉴로 접는다', async ({
    page,
  }) => {
    let parent = await createPage(park, { teamspaceId: ts.id }, `L1 ${uniq()}`);
    const chain = [parent];
    for (let i = 2; i <= 6; i++) {
      parent = await createPage(park, { parentId: parent.id }, `L${i} ${uniq()}`);
      chain.push(parent);
    }
    await loginUi(page, 'park.minsu', `p/${parent.id}`);
    const bc = page.getByRole('navigation', { name: '이동 경로' });
    await expect(bc.getByRole('listitem').first()).toContainText('생산관리');
    await expect(bc.getByRole('listitem').last()).toContainText(parent.title);
    await expect(bc.getByRole('button', { name: '이동 경로 모두 보기' })).toBeVisible();
    await expect(bc).not.toContainText(chain[2]!.title);
    await bc.getByRole('button', { name: '이동 경로 모두 보기' }).click();
    await expect(page.getByRole('menuitem', { name: chain[2]!.title })).toBeVisible();
  });

  test('PAGE-06 볼 수 없는 상위는 …로만 표시하고 제목을 드러내지 않는다', async ({ page }) => {
    const admin = await loginApi('admin');
    const sched = seedPage('2026 평가 일정');
    await admin.call('POST', `/pages/${sched}/grants`, {
      subjectType: 'user',
      subjectId: uid('park.minsu'),
      role: 'view',
    });
    try {
      const b = (await park.call('GET', `/pages/${sched}/breadcrumb`)).body;
      expect(JSON.stringify(b)).not.toContain('인사 평가 기준');
      expect(b.items.some((x: any) => x.hidden === true)).toBe(true);
      await loginUi(page, 'park.minsu', `p/${sched}`);
      const bc = page.getByRole('navigation', { name: '이동 경로' });
      await expect(bc).toContainText('…');
      await expect(bc).not.toContainText('인사 평가 기준');
      await expect(page.locator('body')).not.toContainText('인사 평가 기준');
    } finally {
      const acc = (await admin.call('GET', `/pages/${sched}/access`)).body;
      for (const e of acc.entries ?? [])
        if (e.subject?.id === uid('park.minsu') && e.source?.type === 'direct')
          await admin.call('DELETE', `/pages/${sched}/grants/${e.source.grantId}`);
      await admin.dispose();
    }
  });

  test('PAGE-06 페이지 정보 패널: 만든 사람·시각, 마지막 편집자·시각, 글자 수, 검증 상태', async ({
    page,
  }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `정보 ${uniq()}`);
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '페이지 메뉴' })
      .click();
    await page.getByRole('menuitem', { name: '페이지 정보' }).click();
    const panel = page.getByRole('complementary', { name: '페이지 정보' });
    await expect(panel).toBeVisible();
    for (const label of ['만든 사람', '마지막 편집', '글자 수'])
      await expect(panel.getByRole('term').filter({ hasText: label })).toBeVisible();
    await expect(panel.getByRole('definition').first()).toContainText(
      /박민수 ?\d{4}\. \d+\. \d+\. (오전|오후) \d+:\d{2}/,
    );
    // 검증 상태(VRF, M3) 행: 검증 전 페이지에도 '검증 안 됨' 같은 상태를 보여야 AC 충족
    await expect(panel.getByRole('term').filter({ hasText: '검증' })).toBeVisible();
  });
});

test.describe('PAGE-07 즐겨찾기 · 최근 · 홈', () => {
  test('PAGE-07 상단 별·페이지 메뉴로 즐겨찾기, 사이드바에서 드래그 정렬(사용자별)', async ({
    page,
  }) => {
    const me = await loginApi('seo.jihoo');
    await me.call('PUT', '/me/favorites', { pageIds: [] });
    const a = await createPage(park, { teamspaceId: ts.id }, `별A ${uniq()}`);
    const b = await createPage(park, { teamspaceId: ts.id }, `별B ${uniq()}`);
    await loginUi(page, 'seo.jihoo', `p/${a.id}`);
    await page.getByRole('button', { name: '즐겨찾기에 추가' }).click();
    await expect(page.getByRole('button', { name: '즐겨찾기에서 빼기' })).toBeVisible();
    const row = item(tsTree(page), b.title);
    await row.hover();
    await row.getByRole('button', { name: `페이지 메뉴: ${b.title}` }).click();
    await page.getByRole('menuitem', { name: '즐겨찾기에 추가' }).click();
    const fav = nav(page).getByRole('region', { name: '즐겨찾기' });
    await expect(fav.getByText(a.title)).toBeVisible();
    await expect(fav.getByText(b.title)).toBeVisible();
    expect((await me.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId)).toEqual([
      a.id,
      b.id,
    ]);
    await fav
      .getByText(b.title)
      .dragTo(fav.getByText(a.title), { targetPosition: { x: 10, y: 2 } });
    await expect
      .poll(async () =>
        (await me.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId),
      )
      .toEqual([b.id, a.id]);
    // 다른 사용자 즐겨찾기에는 없음
    expect(
      (await park.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId),
    ).not.toContain(a.id);
    await me.call('PUT', '/me/favorites', { pageIds: [] });
    await me.dispose();
  });

  test('PAGE-07 최근 방문 50개, 홈: 최근 방문 · 내가 최근 편집 · 나를 멘션 · 검토 기한', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const me = await loginApi('lim.junho');
    const it = await teamspaceByName(me, 'IT 보안');
    const ids: string[] = [];
    for (let i = 0; i < 52; i++) {
      const p = await createPage(me, { teamspaceId: it.id }, `최근 ${i}`);
      await me.call('POST', `/pages/${p.id}/visit`);
      ids.push(p.id);
    }
    const recent = (await me.call('GET', '/me/recent')).body.items;
    expect(recent).toHaveLength(50);
    expect(recent[0].page.id).toBe(ids[51]);
    expect(recent.map((r: any) => r.page.id)).not.toContain(ids[0]);
    const home = (await me.call('GET', '/home')).body;
    expect(Object.keys(home)).toEqual(
      expect.arrayContaining(['recentVisits', 'recentlyEdited', 'mentions', 'reviewsDue']),
    );
    await loginUi(page, 'lim.junho');
    const main = page.getByRole('main');
    for (const h of ['최근 방문', '내가 최근 편집', '나를 멘션'])
      await expect(main.getByRole('heading', { name: h })).toBeVisible();
    await expect(
      main.getByRole('region', { name: '최근 방문' }).getByRole('link').first(),
    ).toContainText('최근 51');
    // 검토 기한 섹션은 항목이 있을 때 보인다 → 내가 검증자인 페이지를 만료 7일 전으로
    const vp = ids[0]!;
    await me.call('PUT', `/pages/${vp}/verification`, {});
    psql(
      `UPDATE page_verifications SET expires_at = now() + interval '7 days' WHERE page_id='${vp}'`,
    );
    expect(
      ((await me.call('GET', '/home')).body.reviewsDue as any[]).map((r) => r.page.id),
    ).toContain(vp);
    await page.reload();
    await expect(main.getByRole('heading', { name: /검토 기한/ })).toBeVisible();
    await me.dispose();
  });

  test('PAGE-07 권한을 잃은 페이지는 즐겨찾기·최근에서 자동으로 숨긴다', async ({ page }) => {
    const owner = await loginApi('seo.jihoo');
    const closed = await createTeamspace(owner, { name: `잃음 ${uniq()}`, visibility: 'closed' });
    await owner.call('POST', `/teamspaces/${closed.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('yoon.seoyeon') }],
    });
    const p = await createPage(owner, { teamspaceId: closed.id }, `잃을 페이지 ${uniq()}`);
    const me = await loginApi('yoon.seoyeon');
    await me.call('POST', `/pages/${p.id}/visit`);
    const favs = (await me.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId);
    await me.call('PUT', '/me/favorites', { pageIds: [...favs, p.id] });
    expect((await me.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId)).toContain(
      p.id,
    );
    await loginUi(page, 'yoon.seoyeon');
    await expect(
      nav(page).getByRole('region', { name: '즐겨찾기' }).getByText(p.title),
    ).toBeVisible();
    await owner.call('DELETE', `/teamspaces/${closed.id}/members/${uid('yoon.seoyeon')}`);
    expect(
      (await me.call('GET', '/me/favorites')).body.items.map((x: any) => x.pageId),
    ).not.toContain(p.id);
    expect(
      (await me.call('GET', '/me/recent')).body.items.map((x: any) => x.page.id),
    ).not.toContain(p.id);
    expect(JSON.stringify((await me.call('GET', '/home')).body)).not.toContain(p.id);
    await page.reload();
    await expect(
      nav(page).getByRole('region', { name: '즐겨찾기' }).getByText(p.title),
    ).toHaveCount(0);
    await expect(page.getByRole('main')).not.toContainText(p.title);
    await me.call('PUT', '/me/favorites', { pageIds: favs });
    await me.dispose();
    await owner.dispose();
  });
});

// rt helper가 쓰이도록(이벤트 수신 확인은 perm-hiding.spec에서)
void openRt;
