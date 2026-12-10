import type { Page } from '@playwright/test';
import { createTeamspace, loginApi, uniq, type Session } from '../support/api';
import { body, openFresh, stored, textOf } from '../support/editor';
import { expect, test } from '../support/fixtures';

// 1차 미작성 항목 재확인: BLK-03, BLK-06 여러 블록, BLK-01 붙여넣기 새 blockId
const HANDLE = 'han.yuna';
let s: Session;
let ts: { id: string };
test.beforeAll(async () => {
  s = await loginApi(HANDLE);
  ts = await createTeamspace(s, { name: `QA 재확인 ${uniq()}` });
});
test.afterAll(async () => s?.dispose());

async function selectText(page: Page, text: string) {
  await body(page).evaluate((el, t) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + t.length);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(r);
        return;
      }
    }
    throw new Error('text not found');
  }, text);
}

test.describe('BLK-03 인라인 서식 · 선택 툴바', () => {
  test('BLK-03 Ctrl+B/I/U/Shift+S/E 서식, 선택 툴바(전환·서식·링크·색·댓글), 링크는 http/https/mailto/내부만', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `서식 ${uniq()}`);
    await page.keyboard.type('굵게 기울임 밑줄 취소 코드 링크 색깔');
    const ed = body(page);
    for (const [word, key, tag] of [
      ['굵게', 'Control+b', 'strong'],
      ['기울임', 'Control+i', 'em'],
      ['밑줄', 'Control+u', 'u'],
      ['취소', 'Control+Shift+s', 's'],
      ['코드', 'Control+e', 'code'],
    ] as const) {
      await selectText(page, word);
      await page.keyboard.press(key);
      await expect(ed.locator(tag).filter({ hasText: word }), word).toHaveCount(1);
    }
    await selectText(page, '링크');
    const tb = page.getByRole('toolbar', { name: '서식' });
    await expect(tb).toBeVisible();
    await expect(tb.getByRole('combobox', { name: '블록 전환' })).toBeVisible();
    for (const n of ['굵게', '기울임', '밑줄', '취소선', '인라인 코드', '링크', '색', '댓글'])
      await expect(tb.getByRole('button', { name: n }).first(), n).toBeVisible();
    await page.keyboard.press('Control+Shift+k');
    const input = page.getByPlaceholder('링크 주소 붙여넣기');
    await input.fill('javascript:alert(1)');
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('http, https, mailto 주소나 페이지 링크만 넣을 수 있습니다'),
    ).toBeVisible();
    await input.fill('https://www.sae-a.com');
    await page.keyboard.press('Enter');
    await expect(ed.locator('a[href="https://www.sae-a.com"]')).toHaveText('링크');
    await selectText(page, '색깔');
    await tb.getByRole('button', { name: '색' }).click();
    const textColors = tb.getByRole('group', { name: '글자색' }).getByRole('button');
    await expect(textColors).toHaveCount(10); // 기본 + 9색
    await expect(tb.getByRole('group', { name: '배경색' }).getByRole('button')).toHaveCount(10);
    await tb.getByRole('button', { name: '빨강 글자색' }).click();
    await expect.poll(async () => JSON.stringify(await stored(s, p.id))).toMatch(/red/);
    expect(JSON.stringify(await stored(s, p.id))).not.toContain('javascript:');
  });
});

test.describe('BLK-06 · BLK-01 재확인', () => {
  test('BLK-06 여러 블록을 선택해 한 번에 옮긴다', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `여러블록 ${uniq()}`);
    for (const t of ['하나', '둘', '셋', '넷']) {
      await page.keyboard.type(t);
      await page.keyboard.press('Enter');
    }
    // 셋~넷을 글 선택으로 걸치고, 셋의 ⋮⋮를 끌어 하나 위로
    await body(page).evaluate((el) => {
      const ps = Array.from(el.querySelectorAll('p'));
      const a = ps.find((p) => p.textContent === '셋')!.firstChild!;
      const b = ps.find((p) => p.textContent === '넷')!.firstChild!;
      const r = document.createRange();
      r.setStart(a, 0);
      r.setEnd(b, 1);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await body(page).locator('p').filter({ hasText: '셋' }).hover();
    await page
      .getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' })
      .dragTo(body(page).locator('p').filter({ hasText: '하나' }), {
        targetPosition: { x: 20, y: 2 },
      });
    await expect
      .poll(async () =>
        (await body(page).locator('p').allTextContents()).filter(Boolean).slice(0, 4),
      )
      .toEqual(['셋', '넷', '하나', '둘']);
    const order = (await body(page).locator('p').allTextContents()).filter(Boolean);
    expect(order.slice(0, 4)).toEqual(['셋', '넷', '하나', '둘']);
    await expect.poll(async () => textOf(await stored(s, p.id))).toBe('셋넷하나둘');
  });

  test('BLK-01 복사·붙여넣기한 블록은 새 blockId를 받는다', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `붙여넣기ID ${uniq()}`);
    await page.keyboard.type('# 원본 제목');
    await page.keyboard.press('Enter');
    await page.keyboard.type('원본 문단');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+v');
    await expect(body(page).locator('h1')).toHaveCount(2);
    await expect
      .poll(async () => (await stored(s, p.id)).content!.filter((n) => n.type === 'heading').length)
      .toBe(2);
    const ids = (await stored(s, p.id)).content!.map((n) => n.attrs?.blockId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
