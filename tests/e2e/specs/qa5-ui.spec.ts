import type { Page } from '@playwright/test';
import * as Y from 'yjs';
import {
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { body, stored, textOf } from '../support/editor';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { png } from '../support/images';
import { openDoc, sleep, until } from '../support/realtime';
import { appendBlocks, cdoc, ulid } from '../support/ydoc';

// QA 5차 — 03 미확인 줄 중 화면 쪽 조건
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
const nav = (p: Page) => p.getByRole('navigation', { name: '사이드바' });
const topBar = (p: Page) => p.getByRole('banner', { name: '상단 바' });
let owner: Session; // 서지후
let mem: Session; // 윤서연(멤버)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('seo.jihoo');
  mem = await loginApi('yoon.seoyeon');
  ts = await createTeamspace(owner, {
    name: `QA5 UI ${uniq()}`,
    visibility: 'closed',
    memberRole: 'edit',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [{ subjectType: 'user', subjectId: uid('yoon.seoyeon') }],
  });
});
test.afterAll(async () => {
  for (const s of [owner, mem]) await s?.dispose();
});
async function withBody(title: string, parts: Parameters<typeof appendBlocks>[1]) {
  const p = await createPage(owner, { teamspaceId: ts.id }, title);
  const d = await openDoc(owner, p.id);
  appendBlocks(d.doc, parts);
  await until(async () => textOf(await stored(owner, p.id)).length > 0, 10_000, 'saved');
  d.destroy();
  return p;
}
/** 마지막 편집 뒤 10분이 지난 것처럼 Redis 시각을 돌려 idle 스냅샷을 만든다 (VER-01 테스트와 같은 방법) */
async function snapshot(pageId: string) {
  const before = (await owner.call('GET', `/pages/${pageId}/versions`)).body.items.length;
  await until(
    () => redisCli('HGET', `collab:edit:${pageId}`, 'last') !== '',
    10_000,
    'edit recorded',
  );
  const old = String(Date.now() - 11 * 60_000);
  redisCli('HSET', `collab:edit:${pageId}`, 'last', old, 'first', old);
  await until(
    async () => (await owner.call('GET', `/pages/${pageId}/versions`)).body.items.length > before,
    90_000,
    'snapshot',
  );
}

test.describe('PAGE-02 · PAGE-04', () => {
  test('PAGE-02 커버는 업로드 이미지로 바꿀 수 있고(이미지 올리기), 아이콘도 이미지 업로드를 고를 수 있다', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `커버 ${uniq()}`);
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    const head = page.getByRole('main');
    await head.getByRole('heading', { level: 1 }).hover();
    await head.getByRole('button', { name: '커버', exact: true }).click();
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.cover?.type ?? null)
      .not.toBeNull();
    await page.locator('.group\\/cover').hover();
    await page.getByRole('button', { name: '커버 교체' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '이미지 올리기' }).click();
    await (
      await chooser
    ).setFiles({ name: 'cover.png', mimeType: 'image/png', buffer: await png(600, 200) });
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.cover?.type, {
        timeout: 15_000,
      })
      .toBe('file');
    await expect(page.locator('.group\\/cover img')).toBeVisible();
    // 아이콘: 이모지 외에 이미지 업로드가 있어야 한다(03 PAGE-02 "이모지 또는 업로드 이미지")
    await head.getByRole('heading', { level: 1 }).hover();
    await head.getByRole('button', { name: '아이콘', exact: true }).click();
    const picker = page
      .getByRole('dialog', { name: '페이지 아이콘' })
      .or(page.getByRole('group', { name: '페이지 아이콘' }))
      .first();
    await expect(picker).toBeVisible();
    // QA6: 아이콘 고르기는 탭("이모지" · "이미지 올리기") 구조 → 탭을 고르면 "파일 선택"
    await picker.getByRole('tab', { name: '이미지 올리기' }).click();
    await expect(picker.getByRole('button', { name: '파일 선택' })).toBeVisible();
  });

  test('PAGE-04 사이드바 드래그: 위·아래 드롭 선 표시와 순서 변경, 페이지 메뉴 "이동…"으로 검색해 옮기기', async ({
    page,
  }) => {
    const t = await createTeamspace(owner, { name: `QA5 순서 ${uniq()}`, visibility: 'closed' });
    const a = await createPage(owner, { teamspaceId: t.id }, `가순서 ${uniq()}`);
    const b = await createPage(owner, { teamspaceId: t.id }, `나순서 ${uniq()}`);
    const c = await createPage(owner, { teamspaceId: t.id }, `다순서 ${uniq()}`);
    const dest = await createPage(owner, { teamspaceId: ts.id }, `옮길곳 ${uniq()}`);
    await loginUi(page, 'seo.jihoo', `p/${a.id}`);
    const tree = nav(page).getByRole('tree', { name: '팀스페이스' });
    const row = (title: string) =>
      tree.getByRole('treeitem', { name: title, exact: true }).locator('.tree-row').first();
    await expect(row(c.title)).toBeVisible();
    const order = async () =>
      ((await owner.call('GET', `/teamspaces/${t.id}/tree`)).body.items as any[]).map(
        (i) => i.title,
      );
    expect(await order()).toEqual([a.title, b.title, c.title]);
    // C를 A 위쪽 가장자리로 → "위" 드롭 선 → C, A, B
    const drag = async (src: string, dst: string, where: 'top' | 'bottom') => {
      // HTML5 드래그: 같은 DataTransfer로 dragstart → dragover(가장자리 좌표) → drop (마우스 흉내로는 dragover가 오지 않았다)
      const d = (await row(dst).boundingBox())!;
      const at = { clientX: d.x + 40, clientY: d.y + (where === 'top' ? 3 : d.height - 3) };
      const dt = await page.evaluateHandle(() => new DataTransfer());
      await row(src).dispatchEvent('dragstart', { dataTransfer: dt });
      await row(dst).dispatchEvent('dragenter', { dataTransfer: dt, ...at });
      await row(dst).dispatchEvent('dragover', { dataTransfer: dt, ...at });
      await expect(row(dst).locator('.bg-drop-indicator')).toHaveClass(
        where === 'top' ? /-top-px/ : /-bottom-px/,
      );
      await row(dst).dispatchEvent('drop', { dataTransfer: dt, ...at });
      await row(src).dispatchEvent('dragend', { dataTransfer: dt });
    };
    await drag(c.title, a.title, 'top');
    await expect.poll(order).toEqual([c.title, a.title, b.title]);
    await drag(c.title, b.title, 'bottom');
    await expect.poll(order).toEqual([a.title, b.title, c.title]);
    // 페이지 메뉴 "이동…"
    await topBar(page).getByRole('button', { name: '페이지 메뉴' }).click();
    await page.getByRole('menuitem', { name: '이동…' }).click();
    const dlg = page.getByRole('dialog', { name: `‘${a.title}’ 옮기기` });
    await dlg
      .getByRole('combobox', { name: '팀스페이스·페이지 찾기' })
      .or(dlg.getByLabel('팀스페이스·페이지 찾기'))
      .first()
      .fill(dest.title);
    await dlg
      .getByRole('option', { name: new RegExp(dest.title) })
      .first()
      .click();
    // QA6: 팀스페이스를 넘는 이동이면 확인 대화상자가 뒤늦게 뜬다 → 바로 isVisible()로 보면 놓친다
    const confirm = page
      .getByRole('dialog', { name: `‘${a.title}’ 옮기기` })
      .getByRole('button', { name: '옮기기', exact: true });
    await expect(confirm).toBeVisible();
    await confirm.click();
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${a.id}`)).body.parentId, {
        timeout: 10_000,
      })
      .toBe(dest.id);
  });
});

test.describe('COL-06 · LINK-01 · LINK-03 · CMT-03 · NOTI-02', () => {
  test('COL-06 문서가 5MB를 넘으면 경고 배너, 10MB를 넘기는 입력은 거부되고 "하위 페이지로 나눠 주세요" 안내', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `큰문서화면 ${uniq()}`);
    // 경고는 저장할 때 연결된 화면 모두에 보낸다 → 화면을 먼저 열어 둔다
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await expect(topBar(page).getByText('저장됨')).toBeVisible();
    const d = await openDoc(owner, p.id);
    const chunk = 'ㄱ'.repeat(500_000); // 약 1.5MB
    for (let i = 0; i < 6; i++) {
      appendBlocks(d.doc, [{ type: 'paragraph', parts: [chunk + i] }]);
      await sleep(1500);
    }
    await expect(page.getByText(/문서가 커지고 있습니다\(5MB 넘음\)/)).toBeVisible({
      timeout: 20_000,
    });
    appendBlocks(d.doc, [{ type: 'paragraph', parts: ['ㄴ'.repeat(280_000)] }]);
    await until(async () => (await stored(owner, p.id)).content!.length >= 7, 30_000, 'big saved');
    d.destroy();
    await expect(body(page)).toContainText('ㄴㄴㄴ', { timeout: 20_000 });
    // 약 0.9MB 붙여넣기 → 10MB 초과
    await body(page).locator('p').last().click();
    await page.keyboard.press('End');
    await body(page).evaluate((el) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'ㄷ'.repeat(330_000));
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    });
    await expect(page.getByText(/하위 페이지로 나눠 주세요/).first()).toBeVisible({
      timeout: 20_000,
    });
  });

  test('LINK-01 볼 수 없는 사람을 멘션하면 "OOO님은 이 페이지를 볼 수 없어 알림이 가지 않습니다 · 공유하기"', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `못보는멘션 ${uniq()}`);
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await body(page).click();
    await page.keyboard.type('@권나리');
    await page
      .getByRole('option', { name: /권나리/ })
      .first()
      .click();
    await expect(
      page.getByText('권나리님은 이 페이지를 볼 수 없어 알림이 가지 않습니다'),
    ).toBeVisible();
    await page.getByRole('button', { name: '공유하기' }).click();
    await expect(page.getByRole('dialog', { name: /공유/ })).toBeVisible();
    await sleep(2500);
    expect(
      (
        (await (await loginApi('kwon.nari')).call('GET', '/notifications?limit=30')).body
          .items as any[]
      ).some((n) => n.pageId === p.id),
    ).toBe(false);
  });

  test('LINK-03 날짜 멘션 표시는 사용자 언어를 따른다(한국어 2026. 12. 24. ↔ 영어 Dec 24, 2026)', async ({
    page,
  }) => {
    const p = await withBody(`날짜멘션 ${uniq()}`, [
      { type: 'paragraph', parts: ['마감 ', { mention: { kind: 'date', date: '2026-12-24' } }] },
    ]);
    const yuna = await loginApi('yoon.seoyeon');
    try {
      await yuna.call('PATCH', '/me', { locale: 'ko' });
      await loginUi(page, 'yoon.seoyeon', `p/${p.id}`);
      await expect(body(page).locator('[data-kind="date"]')).toHaveText('@2026. 12. 24.');
      // 화면 언어는 이 기기 저장값(설정 화면)을 따른다 — 서버 locale만 바꾸면 반영되지 않는다(보고)
      await page.goto(page.url().replace(/p\/.*/, 'settings'));
      await page.getByRole('combobox', { name: '언어' }).selectOption('en');
      await expect(page.getByRole('combobox', { name: 'Language' })).toBeVisible({
        timeout: 15_000,
      });
      await page.goto(page.url().replace(/settings.*/, `p/${p.id}`));
      await expect(
        page.getByRole('textbox', { name: / content$/ }).locator('[data-kind="date"]'),
      ).toHaveText('@Dec 24, 2026');
    } finally {
      await yuna.call('PATCH', '/me', { locale: 'ko' });
      await yuna.dispose();
    }
  });

  test('CMT-03 댓글 본문 서식: 굵게(Ctrl+B)·기울임(Ctrl+I)·코드(Ctrl+E)·링크(주소 자동)·멘션이 저장되고 보인다', async ({
    page,
  }) => {
    const p = await withBody(`댓글서식 ${uniq()}`, [{ type: 'paragraph', parts: ['본문'] }]);
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await topBar(page).getByRole('button', { name: '댓글' }).click();
    await page.getByRole('button', { name: '페이지에 댓글 달기' }).click();
    const box = page.getByRole('textbox', { name: '새 댓글' });
    await expect(box).toBeFocused();
    for (const [k, w] of [
      ['Control+b', '굵게'],
      ['Control+i', '기울임'],
      ['Control+e', '코드'],
    ] as const) {
      await page.keyboard.press(k);
      await page.keyboard.type(w);
      await page.keyboard.press(k);
      await page.keyboard.type(' ');
    }
    await page.keyboard.type('https://www.sae-a.com ');
    await page.keyboard.type('@윤서');
    await page
      .getByRole('option', { name: /윤서연/ })
      .first()
      .click();
    await page.keyboard.press('Enter');
    let th: any;
    await until(
      async () => {
        th = ((await owner.call('GET', `/pages/${p.id}/comments`)).body.items as any[])[0];
        return !!th;
      },
      10_000,
      'comment',
    );
    const js = JSON.stringify(th.comments[0].body);
    for (const m of ['"bold"', '"italic"', '"code"', '"link"', '"mention"'])
      expect(js, m).toContain(m);
    expect(js).toContain('https://www.sae-a.com');
    const card = page
      .getByRole('complementary', { name: '댓글' })
      .locator('article[data-thread-id]')
      .first();
    await expect(card.locator('strong')).toHaveText('굵게');
    await expect(card.locator('em')).toHaveText('기울임');
    await expect(card.locator('code')).toHaveText('코드');
    await expect(card.getByRole('link', { name: 'https://www.sae-a.com' })).toBeVisible();
    await expect(card).toContainText('@윤서연');
  });

  test('NOTI-02 페이지 메뉴 "페이지 팔로우"(체크됨)를 누르면 팔로우가 해제된다', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `팔로우해제 ${uniq()}`); // 만든 사람 자동 팔로우
    expect((await owner.call('GET', `/pages/${p.id}`)).body.following).toBe(true);
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await topBar(page).getByRole('button', { name: '페이지 메뉴' }).click();
    const item = page.getByRole('menuitemcheckbox', { name: '페이지 팔로우' });
    await expect(item).toHaveAttribute('aria-checked', 'true');
    await item.click();
    await expect(page.getByText('팔로우를 그만뒀습니다')).toBeVisible();
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.following)
      .toBe(false);
  });
});

test.describe('SRCH-01 화면', () => {
  test('SRCH-01 빠른 검색은 150ms 디바운스(빠르게 친 글자는 한 번만 요청), 결과 표시는 빠르다', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `디바운스 ${uniq()}`);
    await loginUi(page, 'seo.jihoo');
    const reqs: Array<{ q: string; at: number }> = [];
    page.on('request', (r) => {
      if (r.url().includes('/search/quick'))
        reqs.push({ q: new URL(r.url()).searchParams.get('q') ?? '', at: Date.now() });
    });
    await page.mouse.move(1, 1); // QA4 불안정(마우스 아래 최근 항목이 선택되는 문제)과 분리
    await page.keyboard.press('Control+k');
    const dlg = page.getByRole('dialog', { name: /검색/ });
    await expect(dlg).toBeVisible();
    await sleep(300);
    reqs.length = 0;
    await page.evaluate(() => {
      (window as any).__lastInput = 0;
      document.addEventListener('input', () => ((window as any).__lastInput = Date.now()), true);
    });
    const tStart = Date.now();
    await page.keyboard.type(p.title, { delay: 30 });
    const tLast: number = await page.evaluate(() => (window as any).__lastInput);
    await expect(dlg.getByRole('option', { selected: true })).toHaveAccessibleName(
      new RegExp(p.title),
    );
    const tShown = Date.now();
    test.info().annotations.push({
      type: 'metric',
      description: `입력 ${tLast - tStart}ms 동안 요청 ${reqs.length}개 ${JSON.stringify(reqs.map((r) => [r.q, r.at - tLast]))}, 마지막 입력 → 결과 ${tShown - tLast}ms`,
    });
    const typed = reqs.filter((r) => r.q.length > 0);
    expect(typed.length).toBe(1);
    expect(typed[0]!.q).toBe(p.title);
    expect(typed[0]!.at - tLast).toBeGreaterThanOrEqual(140);
    expect(tShown - tLast).toBeLessThan(150 + 300 + 200);
  });

  test('SRCH-01 (QA4 불안정 재현) 최근 방문 목록 위에 마우스가 있어도 결과가 바뀌면 첫 결과가 선택된다', async ({
    page,
  }) => {
    const visits: Array<{ id: string }> = [];
    for (let i = 0; i < 9; i++)
      visits.push(await createPage(owner, { teamspaceId: ts.id }, `최근방문 ${i} ${uniq()}`));
    for (const v of visits) await owner.call('POST', `/pages/${v.id}/visit`);
    const target = await createPage(owner, { teamspaceId: ts.id }, `새탭검색재현 ${uniq()}`);
    await loginUi(page, 'seo.jihoo');
    await page.keyboard.press('Control+k');
    const dlg = page.getByRole('dialog', { name: /검색/ });
    const options = dlg.getByRole('option');
    await expect(options.nth(6)).toBeVisible();
    // 마우스를 7번째 최근 항목 위에 둔다(QA4 전체 회귀에서 로그인 버튼 위치가 그 자리였다)
    const box = (await options.nth(6).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(options.nth(6)).toHaveAttribute('aria-selected', 'true');
    await dlg.getByRole('combobox').focus();
    await page.keyboard.type(target.title);
    await expect(dlg.getByRole('option', { name: new RegExp(target.title) }).first()).toBeVisible();
    await sleep(500);
    const sel = await dlg.getByRole('option', { selected: true }).allTextContents();
    test.info().annotations.push({
      type: 'note',
      description: `결과가 바뀐 뒤 선택된 항목: ${JSON.stringify(sel)}`,
    });
    await expect(dlg.getByRole('option', { selected: true })).toHaveAccessibleName(
      new RegExp(target.title),
      { timeout: 3_000 },
    );
  });
});

test.describe('TPL-01 · TPL-02 화면', () => {
  test('TPL-01 빈 페이지 "템플릿으로 시작" → 갤러리(분류 탭) → 미리 보기 → "이 템플릿 사용"이면 지금 페이지를 채운다 · 사이드바 "템플릿"도 갤러리', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id });
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await page.getByRole('button', { name: '템플릿으로 시작' }).click();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: '템플릿', level: 1 })).toBeVisible();
    const galleryUrl = page.url();
    test.info().annotations.push({ type: 'note', description: `갤러리 주소 ${galleryUrl}` });
    for (const tab of ['전체', '기본', '워크스페이스', '팀스페이스', '내 템플릿'])
      await expect(main.getByRole('tab', { name: tab })).toBeVisible();
    await main.getByRole('button', { name: /^회의록/ }).click();
    const prev = main.getByRole('region', { name: '템플릿 미리 보기' });
    await expect(prev).toContainText('안건');
    await prev.getByRole('button', { name: '이 템플릿 사용' }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${p.id}`));
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}`)).body.title)
      .toMatch(/회의록/);
    await expect.poll(async () => textOf(await stored(owner, p.id))).toContain('안건');
    // 사이드바 "템플릿"
    await nav(page)
      .getByRole('link', { name: /템플릿/ })
      .or(nav(page).getByRole('button', { name: /템플릿/ }))
      .first()
      .click();
    await expect(
      page.getByRole('main').getByRole('heading', { name: '템플릿', level: 1 }),
    ).toBeVisible();
  });

  test('TPL-01 내용이 있는 페이지에서 "이 템플릿 사용"은 새 하위 페이지를 만든다', async ({
    page,
  }) => {
    const p = await withBody(`내용있음 ${uniq()}`, [{ type: 'paragraph', parts: ['이미 쓴 글'] }]);
    const empty = await createPage(owner, { teamspaceId: ts.id });
    await loginUi(page, 'seo.jihoo', `p/${empty.id}`);
    await page.getByRole('button', { name: '템플릿으로 시작' }).click();
    await expect(
      page.getByRole('main').getByRole('heading', { name: '템플릿', level: 1 }),
    ).toBeVisible();
    const url = page.url().replace(empty.id, p.id);
    expect(url).toContain(p.id);
    await page.goto(url);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: /^회의록/ }).click();
    await main
      .getByRole('region', { name: '템플릿 미리 보기' })
      .getByRole('button', { name: '이 템플릿 사용' })
      .click();
    await expect
      .poll(
        async () =>
          (
            (await owner.call('GET', `/teamspaces/${ts.id}/tree?parentId=${p.id}`)).body
              .items as any[]
          ).length,
        { timeout: 10_000 },
      )
      .toBe(1);
    expect(textOf(await stored(owner, p.id))).toContain('이미 쓴 글');
    expect(textOf(await stored(owner, p.id))).not.toContain('안건');
  });

  test('TPL-01 분류: 워크스페이스 공용·내가 속한 팀스페이스·내 템플릿만, 속하지 않은 팀스페이스 템플릿은 없다', async ({
    page,
  }) => {
    const admin = await loginApi('admin');
    const other = await loginApi('kwon.nari');
    try {
      const src = await withBody(`템플릿원본 ${uniq()}`, [{ type: 'paragraph', parts: ['원본'] }]);
      const k = uniq('분류');
      const mk = async (s: Session, body: Record<string, unknown>) => {
        const r = await s.call('POST', '/templates', body);
        expect(r.status, JSON.stringify(r.body)).toBe(201);
      };
      await mk(owner, { fromPageId: src.id, scope: 'user', name: `내것 ${k}` });
      await mk(owner, {
        fromPageId: src.id,
        scope: 'teamspace',
        teamspaceId: ts.id,
        name: `팀것 ${k}`,
      });
      const ats = await createTeamspace(admin, {
        name: `QA5 관리자원본 ${k}`,
        visibility: 'closed',
      });
      const wsPage = await createPage(admin, { teamspaceId: ats.id }, `관리자원본 ${k}`);
      await mk(admin, { fromPageId: wsPage.id, scope: 'workspace', name: `공용 ${k}` });
      const ots = await createTeamspace(other, {
        name: `QA5 남의팀 ${uniq()}`,
        visibility: 'closed',
      });
      const op = await createPage(other, { teamspaceId: ots.id }, `남의원본 ${k}`);
      await mk(other, {
        fromPageId: op.id,
        scope: 'teamspace',
        teamspaceId: ots.id,
        name: `남의팀것 ${k}`,
      });
      await mk(other, { fromPageId: op.id, scope: 'user', name: `남의것 ${k}` });
      await loginUi(page, 'seo.jihoo');
      await nav(page)
        .getByRole('link', { name: /템플릿/ })
        .or(nav(page).getByRole('button', { name: /템플릿/ }))
        .first()
        .click();
      const main = page.getByRole('main');
      const list = () => main.getByRole('list', { name: '템플릿 목록' });
      await main.getByRole('tab', { name: '내 템플릿' }).click();
      await expect(list()).toContainText(`내것 ${k}`);
      await expect(list()).not.toContainText(`남의것 ${k}`);
      await main.getByRole('tab', { name: '팀스페이스' }).click();
      await expect(list()).toContainText(`팀것 ${k}`);
      await expect(list()).not.toContainText(`남의팀것 ${k}`);
      {
        await main.getByRole('tab', { name: '워크스페이스' }).click();
        await expect(list()).toContainText(`공용 ${k}`);
      }
      await main.getByRole('tab', { name: '전체' }).click();
      await expect(list()).not.toContainText(`남의`);
    } finally {
      await admin.dispose();
      await other.dispose();
    }
  });

  test('TPL-02 페이지 메뉴 "템플릿으로 저장": 이름·설명·범위(나만/팀스페이스), 워크스페이스 범위는 관리자에게만', async ({
    page,
  }) => {
    const p = await withBody(`저장원본 ${uniq()}`, [{ type: 'paragraph', parts: ['템플릿 본문'] }]);
    const name = `화면저장 ${uniq()}`;
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await topBar(page).getByRole('button', { name: '페이지 메뉴' }).click();
    await page.getByRole('menuitem', { name: '템플릿으로 저장' }).click();
    const dlg = page.getByRole('dialog', { name: '템플릿으로 저장' });
    await dlg.getByLabel('이름').fill(name);
    await dlg.getByLabel('설명 (선택)').fill('화면에서 저장한 설명');
    const scope = dlg.getByRole('combobox', { name: '범위' });
    const opts = await scope.locator('option').allTextContents();
    test.info().annotations.push({
      type: 'note',
      description: `범위 선택지(일반 멤버) ${JSON.stringify(opts)}`,
    });
    expect(opts).toContain('나만');
    expect(opts).toContain(`‘${ts.name}’ 팀스페이스`);
    expect(opts).not.toContain('워크스페이스 전체');
    await scope.selectOption({ label: `‘${ts.name}’ 팀스페이스` });
    await dlg.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('템플릿으로 저장했습니다')).toBeVisible();
    const t = psql(
      `SELECT scope||'|'||coalesce(description,'') FROM templates WHERE name='${name}'`,
    );
    expect(t).toBe('teamspace|화면에서 저장한 설명');
    // 관리자에게는 워크스페이스 범위가 보인다
    const adminS = await loginApi('admin');
    const ats = await createTeamspace(adminS, {
      name: `QA5 관리자 ${uniq()}`,
      visibility: 'closed',
    });
    const ap = await createPage(adminS, { teamspaceId: ats.id }, `관리자저장 ${uniq()}`);
    await page.context().clearCookies();
    await loginUi(page, 'admin', `p/${ap.id}`);
    await topBar(page).getByRole('button', { name: '페이지 메뉴' }).click();
    await page.getByRole('menuitem', { name: '템플릿으로 저장' }).click();
    const adminOpts = await page
      .getByRole('dialog', { name: '템플릿으로 저장' })
      .getByRole('combobox', { name: '범위' })
      .locator('option')
      .allTextContents();
    expect(adminOpts).toContain('워크스페이스 전체');
  });
});

test.describe('VER-02 · IO-06 · VRF-02 · VRF-03', () => {
  test('VER-02 우측 패널 버전 목록에 시각·편집자 아바타, 고르면 읽기 전용 미리 보기', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `버전패널 ${uniq()}`);
    const d1 = await openDoc(owner, p.id);
    const d2 = await openDoc(mem, p.id);
    appendBlocks(d1.doc, [{ type: 'paragraph', parts: ['서지후 버전 글'] }]);
    appendBlocks(d2.doc, [{ type: 'paragraph', parts: ['윤서연 버전 글'] }]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('윤서연 버전 글'),
      10_000,
      'saved',
    );
    await snapshot(p.id);
    d1.destroy();
    d2.destroy();
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await topBar(page).getByRole('button', { name: '버전 기록' }).click();
    const panel = page
      .getByRole('complementary', { name: '버전 기록' })
      .or(page.getByRole('region', { name: '버전 기록' }))
      .first();
    await expect(panel).toBeVisible();
    const item = panel
      .getByRole('button')
      .filter({ hasText: /오전|오후|\d{1,2}:\d{2}/ })
      .first();
    await expect(item).toBeVisible();
    const itemText = await item.innerText();
    test.info().annotations.push({
      type: 'note',
      description: `버전 항목: ${itemText.replace(/\n/g, ' / ')}`,
    });
    // 아바타는 장식(aria-hidden)이고 이름은 글자로 함께 나온다
    expect(itemText).toMatch(/서지후, 윤서연|윤서연, 서지후/);
    expect(await item.locator('span[aria-hidden] > *').count()).toBe(2);
    await item.click();
    const preview = page
      .getByRole('textbox', { name: /버전 미리 보기 \(읽기 전용\)/ })
      .or(page.getByRole('region', { name: /버전 미리 보기/ }))
      .first();
    await expect(preview).toContainText('윤서연 버전 글');
    const editable = await preview.evaluate(
      (el) =>
        (el as HTMLElement).isContentEditable || !!el.querySelector('[contenteditable="true"]'),
    );
    expect(editable).toBe(false);
  });

  test('IO-06 실패한 작업은 내 작업 화면에 원인과 "다시 시도"', async ({ page }) => {
    const buf = Buffer.from('이건 docx가 아닙니다');
    const u = await owner.call('POST', '/imports/uploads', {
      kind: 'docx',
      name: '깨진파일.docx',
      size: buf.length,
    });
    expect(u.status, JSON.stringify(u.body)).toBeLessThan(300);
    await fetch(new URL(u.body.upload.url, BASE_URL), {
      method: 'PUT',
      headers: u.body.upload.headers,
      body: new Uint8Array(buf),
    });
    const j = await owner.call('POST', '/imports', {
      kind: 'docx',
      uploadId: u.body.uploadId,
      target: { teamspaceId: ts.id },
    });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    const id = j.body.id ?? j.body.job?.id;
    let job: any;
    await until(
      async () => {
        job = (await owner.call('GET', `/imports/${id}`)).body;
        return job.status === 'failed';
      },
      60_000,
      'failed',
    );
    test
      .info()
      .annotations.push({ type: 'note', description: `실패 원인 ${JSON.stringify(job.error)}` });
    await loginUi(page, 'seo.jihoo', 'jobs');
    const item = page
      .getByRole('list', { name: '내 작업' })
      .getByRole('listitem')
      .filter({ hasText: '깨진파일' })
      .first();
    await expect(item).toContainText('실패');
    const txt = await item.innerText();
    test
      .info()
      .annotations.push({ type: 'note', description: `작업 항목: ${txt.replace(/\n/g, ' / ')}` });
    expect(
      txt
        .replace(
          /깨진파일\.docx|실패|Word 가져오기|DOCX 가져오기|\d{4}\. \d+\. \d+\.|오전|오후|[\d:·. KB]+/g,
          '',
        )
        .trim().length,
    ).toBeGreaterThan(5);
    const retry = item.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible();
    const resp = page.waitForResponse((r) => r.url().includes(`/imports/${id}/retry`));
    await retry.click();
    const rr = await resp;
    test.info().annotations.push({
      type: 'note',
      description: `다시 시도 응답 ${rr.status()} ${(await rr.text()).slice(0, 200)}`,
    });
    expect([200, 201, 202, 409]).toContain(rr.status());
    if (rr.status() === 409)
      await expect(page.getByText(/다시 시도할 수 없는 작업|파일을 다시 올려/)).toBeVisible();
  });

  test('VRF-02 검토 기한 알림에서 "검증 해제"를 누르면 검증이 풀린다', async ({ page }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `검증해제 ${uniq()}`);
    expect(
      (await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 1 })).status,
    ).toBe(200);
    psql(
      `UPDATE page_verifications SET expires_at = now() + interval '7 days' WHERE page_id='${p.id}'`,
    );
    const ws = psql('SELECT workspace_id FROM pages WHERE id=' + `'${p.id}'`);
    await owner.call('POST', '/notifications/read', { all: true });
    psql(
      `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, group_key) VALUES (gen_random_uuid(), '${ws}', '${uid('seo.jihoo')}', 'review_due', '${p.id}', 'qa5-review:${p.id}')`,
    );
    await loginUi(page, 'seo.jihoo');
    await nav(page)
      .getByRole('button', { name: /알림함/ })
      .click();
    const btn = page.getByRole('button', { name: `‘${p.title}’ 검증 해제` });
    await expect(btn).toBeVisible();
    await expect(page.getByRole('button', { name: `‘${p.title}’ 다시 검증` })).toBeVisible();
    await btn.click();
    await expect(page.getByText('검증을 해제했습니다').first()).toBeVisible();
    await expect
      .poll(async () => (await owner.call('GET', `/pages/${p.id}/info`)).body.verification)
      .toBeNull();
  });

  test('VRF-03 팀스페이스 설정 "검증 현황": 검증됨·곧 만료·기한 지남·검증 안 됨 개수와 목록, 상태 필터·정렬', async ({
    page,
  }) => {
    const t = await createTeamspace(owner, {
      name: `QA5 검증현황 ${uniq()}`,
      visibility: 'closed',
    });
    const mk = (n: string) => createPage(owner, { teamspaceId: t.id }, n);
    const ok = await mk('가 검증됨');
    const soon = await mk('나 곧만료');
    const past = await mk('다 기한지남');
    await mk('라 검증안됨');
    for (const p of [ok, soon, past])
      expect(
        (await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 6 })).status,
      ).toBe(200);
    psql(
      `UPDATE page_verifications SET expires_at = now() + interval '7 days' WHERE page_id='${soon.id}'`,
    );
    psql(
      `UPDATE page_verifications SET expires_at = now() - interval '1 day' WHERE page_id='${past.id}'`,
    );
    await loginUi(page, 'seo.jihoo');
    await nav(page)
      .getByRole('button', { name: `팀스페이스 메뉴: ${t.name}` })
      .click();
    await page.getByRole('menuitem', { name: '팀스페이스 설정' }).click();
    const dlg = page
      .getByRole('dialog')
      .filter({ has: page.getByRole('tab', { name: '검증 현황' }) });
    await dlg.getByRole('tab', { name: '검증 현황' }).click();
    const panel = dlg.getByRole('tabpanel', { name: '검증 현황' });
    for (const [label, n] of [
      ['검증됨', 1],
      ['곧 만료', 1],
      ['기한 지남', 1],
      ['검증 안 됨', 1],
    ] as const)
      await expect(
        panel.getByText(new RegExp(`${label}\\s*${n}|${n}\\s*${label}`)).first(),
      ).toBeVisible();
    const list = panel
      .getByRole('table', { name: '페이지 검증 상태' })
      .or(panel.getByRole('list', { name: '페이지 검증 상태' }))
      .first();
    await expect(list).toContainText('라 검증안됨');
    await panel.getByRole('combobox', { name: '상태' }).selectOption({ label: '기한 지남' });
    await expect(list).toContainText('다 기한지남');
    await expect(list).not.toContainText('가 검증됨');
    await panel.getByRole('combobox', { name: '상태' }).selectOption({ index: 0 });
    await panel.getByRole('combobox', { name: '정렬' }).selectOption({ label: '제목 순' });
    const text = await list.innerText();
    const pos = ['가 검증됨', '나 곧만료', '다 기한지남', '라 검증안됨'].map((x) =>
      text.indexOf(x),
    );
    test.info().annotations.push({ type: 'note', description: `제목 순 위치 ${pos}` });
    expect(pos.every((x) => x >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });
});

test.describe('ADM-02 · ADM-04 · ADM-05', () => {
  test('ADM-02 관리자 화면에서 팀스페이스 삭제(확인) → 멤버는 그 안 페이지를 못 보고 감사 로그에 남는다', async ({
    page,
  }) => {
    const t = await createTeamspace(owner, { name: `QA5 삭제될 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(owner, { teamspaceId: t.id }, `삭제될 안 ${uniq()}`);
    await loginUi(page, 'admin', 'settings/admin/teamspaces');
    await page
      .getByRole('searchbox', { name: '팀스페이스 검색' })
      .or(page.getByLabel('팀스페이스 검색'))
      .first()
      .fill(t.name);
    await page.getByRole('button', { name: `${t.name} 작업` }).click();
    await page.getByRole('menuitem', { name: '삭제' }).click();
    const dlg = page
      .getByRole('alertdialog', { name: `‘${t.name}’ 팀스페이스를 삭제할까요?` })
      .or(page.getByRole('dialog', { name: `‘${t.name}’ 팀스페이스를 삭제할까요?` }))
      .first();
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole('button', { name: '삭제' })).toBeDisabled();
    await dlg.getByRole('textbox').fill(t.name); // 이름을 입력해야 삭제가 켜진다
    await dlg.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByText('팀스페이스를 삭제했습니다.')).toBeVisible();
    await expect.poll(async () => (await owner.call('GET', `/pages/${p.id}`)).status).toBe(404);
    const admin = await loginApi('admin');
    expect(JSON.stringify((await admin.call('GET', '/admin/audit-logs?limit=50')).body)).toContain(
      'teamspace.deleted',
    );
    await admin.dispose();
  });

  test('ADM-04 관리자 화면 감사 로그: 행위자·종류·기간으로 거르고 CSV로 내려받는다', async ({
    page,
  }) => {
    const t = await createTeamspace(owner, {
      name: `QA5 감사화면 ${uniq()}`,
      visibility: 'closed',
    });
    void t;
    await loginUi(page, 'admin', 'settings/admin/audit');
    const main = page.getByRole('main');
    const filters = main.getByRole('search', { name: '감사 로그 필터' });
    await expect(filters).toBeVisible();
    const kind = filters.getByRole('combobox', { name: '종류' });
    await kind
      .selectOption({ label: '팀스페이스 전체' })
      .catch(async () => kind.selectOption({ value: 'teamspace' }));
    const actor = filters
      .getByRole('combobox', { name: '행위자' })
      .or(filters.getByLabel('행위자'))
      .first();
    await actor.click();
    await page.keyboard.type('서지후');
    await page
      .getByRole('option', { name: /서지후/ })
      .first()
      .click();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    await filters.getByLabel('시작일').fill(today);
    await filters.getByLabel('종료일').fill(today);
    const table = main.getByRole('table');
    await expect(table).toContainText(`QA5 감사화면`);
    const rows = await table.getByRole('row').allInnerTexts();
    test.info().annotations.push({
      type: 'note',
      description: `행 ${rows.length}개 · 첫 행 ${rows[1]?.replace(/\n/g, ' / ')}`,
    });
    for (const r of rows.slice(1)) expect(r).toContain('서지후');
    const dl = page.waitForEvent('download');
    await main.getByRole('button', { name: 'CSV 내보내기' }).click();
    const file = await dl;
    expect(file.suggestedFilename()).toMatch(/\.csv$/);
  });

  test('ADM-05 편집기 렌더링은 스키마로만: 문서에 넣은 HTML 문자열·위험 링크·모르는 노드가 실행되지 않는다', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `XSS ${uniq()}`);
    const d = await openDoc(owner, p.id);
    d.doc.transact(() => {
      const frag = d.doc.getXmlFragment('default');
      const para = new Y.XmlElement('paragraph');
      para.setAttribute('blockId', ulid());
      const t = new Y.XmlText();
      t.insert(0, '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>');
      t.insert(t.length, '위험링크', { link: { href: 'javascript:window.__xss=3' } });
      para.insert(0, [t]);
      const evil = new Y.XmlElement('script');
      evil.insert(0, [new Y.XmlText('window.__xss=4')]);
      const img = new Y.XmlElement('image');
      img.setAttribute('blockId', ulid());
      img.setAttribute('fileId', 'x" onerror="window.__xss=5');
      img.setAttribute('onerror', 'window.__xss=6');
      frag.insert(frag.length, [para, evil, img]);
    });
    await sleep(3_000);
    d.destroy();
    let dialogs = 0;
    page.on('dialog', async (dl) => {
      dialogs++;
      await dl.dismiss();
    });
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await expect(body(page)).toContainText('<img src=x onerror=');
    await sleep(1_000);
    expect(await page.evaluate(() => (window as any).__xss ?? null)).toBeNull();
    expect(dialogs).toBe(0);
    expect(await body(page).locator('script, img[onerror], [onerror]').count()).toBe(0);
    const hrefs = await body(page)
      .locator('a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    expect(hrefs.some((h) => h && /^javascript:/i.test(h))).toBe(false);
    void cdoc;
  });
});
