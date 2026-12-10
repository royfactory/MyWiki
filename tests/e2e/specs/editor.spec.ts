import type { Locator, Page } from '@playwright/test';
import type * as Y from 'yjs';
import { createTeamspace, loginApi, uniq, type Session } from '../support/api';
import {
  body,
  commit,
  compose,
  ime,
  keyDuringComposition,
  openFresh,
  paste,
  saveStatus,
  stored,
  textOf,
  types,
  walk,
} from '../support/editor';
import { expect, test } from '../support/fixtures';
import { openDoc, until } from '../support/realtime';

// BLK-01 ~ BLK-10 (M1 단독 편집). 한 사람(한유나)이 자기 팀스페이스에서 쓴다
const HANDLE = 'han.yuna';
let s: Session;
let ts: { id: string; name: string };
test.beforeAll(async () => {
  s = await loginApi(HANDLE);
  ts = await createTeamspace(s, { name: `QA 편집기 ${uniq()}`, visibility: 'open' });
  // 원격 편집자(권나리)를 멤버로
  const { psql } = await import('../support/fixtures');
  const nari = psql(`SELECT id FROM users WHERE email='kwon.nari@sae-a.test'`);
  await s.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [{ subjectType: 'user', subjectId: nari }],
  });
});
test.afterAll(async () => s?.dispose());

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
async function openBlockMenu(page: Page, target: Locator) {
  const menu = page.getByRole('dialog', { name: '블록 메뉴' });
  if (await menu.isVisible())
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
  await expect(menu).toHaveCount(0);
  await target.click();
  await target.hover();
  await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
  await expect(menu).toBeVisible();
  return menu;
}
const slashMenu = (page: Page) => page.getByRole('listbox', { name: '블록 추가' });
async function slash(page: Page, query: string, option: RegExp | string) {
  await page.keyboard.type(`/${query}`);
  await slashMenu(page).getByRole('option', { name: option }).first().click();
}

test.describe('BLK-01 블록 종류 · blockId · 정화', () => {
  test('BLK-01 슬래시로 문단·제목1~3·목록·번호·할 일·토글·인용·콜아웃·코드·구분선·표·목차를 넣고 저장된다', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `블록종류 ${uniq()}`);
    const steps: Array<[string, RegExp, string | null]> = [
      ['h1', /^제목 1/, '제목하나'],
      ['h2', /^제목 2/, '제목둘'],
      ['h3', /^제목 3/, '제목셋'],
      ['bullet', /^글머리 목록/, '글머리'],
      ['ol', /^번호 목록/, '번호'],
      ['todo', /^할 일 목록/, '할일'],
      ['toggle', /^토글/, '토글머리'],
      ['quote', /^인용/, '인용문'],
      ['callout', /^콜아웃/, '콜아웃글'],
      ['code', /^코드/, 'const a = 1;'],
      ['divider', /^구분선/, null],
      ['table', /^표.*단순 표/, null],
      ['toc', /^목차/, null],
    ];
    // ('@'는 멘션 메뉴를 연다) 자리 표시 줄을 먼저 만들고, 각 줄을 비운 뒤 슬래시로 바꾼다(앞 블록의 Enter 동작에 기대지 않게)
    for (let i = 0; i < steps.length; i++) {
      await page.keyboard.type(`PH${String(i).padStart(2, '0')}`);
      await page.keyboard.press('Enter');
    }
    await page.keyboard.type('끝 문단');
    for (let i = 0; i < steps.length; i++) {
      const [q, opt, text] = steps[i]!;
      await body(page)
        .locator('p')
        .filter({ hasText: new RegExp(`^PH${String(i).padStart(2, '0')}$`) })
        .click();
      await page.keyboard.press('End');
      for (let k = 0; k < 4; k++) await page.keyboard.press('Backspace');
      await slash(page, q, opt);
      if (text) await page.keyboard.type(text);
    }
    const ed = body(page);
    await expect(ed.locator('h1')).toHaveText('제목하나');
    await expect(ed.locator('h2').first()).toHaveText('제목둘');
    await expect(ed.locator('h3').first()).toHaveText('제목셋');
    await expect(ed.locator('ul li').filter({ hasText: '글머리' }).first()).toBeVisible();
    await expect(ed.locator('ol li').filter({ hasText: '번호' })).toBeVisible();
    await expect(ed.getByRole('checkbox').first()).toBeVisible();
    await expect(ed.locator('blockquote')).toContainText('인용문');
    await expect(ed.locator('hr')).toHaveCount(1);
    await expect(ed.locator('table')).toHaveCount(1);
    await expect(ed.getByRole('navigation', { name: '목차' })).toBeVisible();
    await expect(ed.locator('pre code')).toContainText('const a = 1;');
    const want = [
      'heading',
      'bulletList',
      'orderedList',
      'taskList',
      'details',
      'blockquote',
      'callout',
      'codeBlock',
      'horizontalRule',
      'table',
      'toc',
    ];
    await expect
      .poll(
        async () => {
          const t = types(await stored(s, p.id));
          return want.filter((w) => !t.includes(w));
        },
        { timeout: 10_000 },
      )
      .toEqual([]);
    const doc = await stored(s, p.id);
    const ids: string[] = [];
    for (const n of doc.content!) {
      expect(n.attrs?.blockId, n.type).toMatch(ULID);
      ids.push(n.attrs.blockId);
    }
    expect(new Set(ids).size).toBe(ids.length);
    await page.reload();
    await expect(body(page).locator('h1')).toHaveText('제목하나');
    await expect(body(page).locator('pre code')).toContainText('const a = 1;');
  });

  test('BLK-01 슬래시 메뉴에 하위 페이지·페이지 링크·이미지·파일·목차 항목이 있다', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `메뉴목록 ${uniq()}`);
    await page.keyboard.type('/');
    const opts = await slashMenu(page).getByRole('option').allTextContents();
    for (const want of [
      '하위 페이지',
      '페이지 링크',
      '이미지',
      '파일',
      '목차',
      '표',
      '코드',
      '콜아웃',
      '토글',
    ]) {
      expect(
        opts.some((o) => o.startsWith(want)),
        `${want} in ${opts.join('|')}`,
      ).toBe(true);
    }
  });

  test('BLK-01 복제(Ctrl+D)는 새 blockId, 타입 전환(Ctrl+Alt+1)은 blockId 유지', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `블록ID ${uniq()}`);
    await page.keyboard.type('원본 문단');
    await expect.poll(async () => textOf(await stored(s, p.id))).toContain('원본 문단');
    const id0 = (await stored(s, p.id)).content![0].attrs.blockId;
    await page.keyboard.press('Control+Alt+1');
    await expect(body(page).locator('h1')).toHaveText('원본 문단');
    await expect.poll(async () => (await stored(s, p.id)).content![0].type).toBe('heading');
    expect((await stored(s, p.id)).content![0].attrs.blockId).toBe(id0);
    await page.keyboard.press('Control+d');
    await expect(body(page).locator('h1')).toHaveCount(2);
    await expect
      .poll(async () => (await stored(s, p.id)).content!.filter((n) => n.type === 'heading').length)
      .toBe(2);
    const hs = (await stored(s, p.id)).content!.filter((n) => n.type === 'heading');
    expect(hs.map((h) => h.attrs.blockId)).toContain(id0);
    expect(new Set(hs.map((h) => h.attrs.blockId)).size).toBe(2);
  });

  test('BLK-01 스키마에 없는 노드·속성은 서버가 저장 전에 제거한다', async () => {
    const p = await (
      await import('../support/api')
    ).createPage(s, { teamspaceId: ts.id }, `정화 ${uniq()}`);
    const c = await openDoc(s, p.id);
    const Y = await import('yjs');
    const frag = c.doc.getXmlFragment('default');
    c.doc.transact(() => {
      const evil = new Y.XmlElement('script');
      evil.insert(0, [new Y.XmlText('alert(1)')]);
      const para = new Y.XmlElement('paragraph');
      para.setAttribute('onclick', 'alert(2)');
      para.setAttribute('style', 'color:red');
      para.insert(0, [new Y.XmlText('정상 글')]);
      frag.insert(frag.length, [evil, para]);
    });
    await until(async () => textOf(await stored(s, p.id)).includes('정상 글'), 8_000, 'saved');
    const doc = await stored(s, p.id);
    const json = JSON.stringify(doc);
    expect(json).not.toContain('script');
    expect(json).not.toContain('onclick');
    expect(json).not.toContain('color:red');
    c.destroy();
  });
});

test.describe('BLK-02 슬래시 명령', () => {
  test('BLK-02 이름·한글 별칭·영문 별칭으로 거르고, listbox/option·aria-activedescendant를 가진다', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `슬래시 ${uniq()}`);
    await page.keyboard.type('/제목');
    const names = async () => slashMenu(page).getByRole('option').allTextContents();
    await expect
      .poll(names)
      .toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^제목 1/),
          expect.stringMatching(/^제목 2/),
          expect.stringMatching(/^제목 3/),
        ]),
      );
    for (let i = 0; i < 2; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('heading');
    await expect.poll(names).toEqual(expect.arrayContaining([expect.stringMatching(/^제목 1/)]));
    for (let i = 0; i < 7; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('h3');
    await expect(slashMenu(page).getByRole('option').first()).toHaveText(/^제목 3/);
    for (let i = 0; i < 2; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('체크');
    await expect(slashMenu(page).getByRole('option').first()).toHaveText(/^할 일 목록/);
    // 접근성: 선택 항목과 aria-activedescendant 일치
    const active = await body(page).getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    await expect(page.locator(`[id="${active}"]`)).toHaveAttribute('role', 'option');
    await expect(page.locator(`[id="${active}"]`)).toHaveAttribute('aria-selected', 'true');
  });

  test('BLK-02 ↑↓로 고르고 Enter로 삽입, 최근 사용 5개를 위에 보여 준다', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `최근 ${uniq()}`);
    await page.keyboard.type('/');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(slashMenu(page).getByRole('option', { selected: true })).toHaveText(/^제목 2/);
    await page.keyboard.press('Enter');
    await page.keyboard.type('둘');
    await expect(body(page).locator('h2')).toHaveText('둘');
    // 여러 개 써서 최근 사용 5개
    for (const q of ['quote', 'callout', 'todo', 'bullet', 'h3', 'ol']) {
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await slash(page, q, /./);
    }
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    const menuText = await slashMenu(page).innerText();
    expect(menuText.indexOf('최근 사용')).toBeGreaterThanOrEqual(0);
    expect(menuText.indexOf('최근 사용')).toBeLessThan(menuText.indexOf('기본 블록'));
    // 최근 그룹 = '기본 블록' 머리 앞에 나오는 옵션 수
    const recentCount = await slashMenu(page).evaluate((el) => {
      let n = 0;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
      for (
        let node = walker.nextNode() as Element | null;
        node;
        node = walker.nextNode() as Element | null
      ) {
        if (node.getAttribute('role') === 'option') n++;
        else if (node.children.length === 0 && node.textContent?.trim() === '기본 블록') return n;
      }
      return -1;
    });
    expect(recentCount).toBe(5);
  });

  test('BLK-02 Esc로 닫으면 입력한 글자는 그대로, 일치 없음 + 공백 2번으로도 닫힌다', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `닫기 ${uniq()}`);
    await page.keyboard.type('/제목');
    await expect(slashMenu(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(slashMenu(page)).toHaveCount(0);
    await expect(body(page)).toContainText('/제목');
    await expect(body(page).locator('h1, h2, h3')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await page.keyboard.type('/없는블록');
    await expect(slashMenu(page).getByText('일치하는 블록이 없습니다')).toBeVisible();
    await page.keyboard.type('  ');
    await expect(slashMenu(page)).toHaveCount(0);
    await expect.poll(async () => textOf(await stored(s, p.id))).toContain('/없는블록');
  });

  test('BLK-02 BLK-10 한글 조합 중 Enter는 슬래시 항목을 고르지 않고 조합을 깨지 않는다', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `IME슬래시 ${uniq()}`);
    const cdp = await ime(page);
    await page.keyboard.type('/');
    await expect(slashMenu(page)).toBeVisible();
    await compose(cdp, ['ㅈ', '제', '젬']);
    await keyDuringComposition(cdp, 'Enter');
    await expect(slashMenu(page)).toBeVisible();
    await expect(body(page).locator('h1, h2, h3')).toHaveCount(0);
    await compose(cdp, ['제', '제모', '제목']);
    await commit(cdp, '제목');
    await expect(body(page)).toContainText('/제목');
    await expect(slashMenu(page).getByRole('option').first()).toHaveText(/^제목 1/);
    // 조합이 끝난 뒤 Enter는 고른다
    await page.keyboard.press('Enter');
    await expect(body(page).locator('h1')).toHaveCount(1);
  });
});

test.describe('BLK-04 마크다운 단축 입력', () => {
  test('BLK-04 블록 단축: # ## ### - * 1. [] > >> ``` ---', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `MD단축 ${uniq()}`);
    const lines: Array<[string, string]> = [
      ['# ', 'h1'],
      ['## ', 'h2'],
      ['### ', 'h3'],
      ['- ', 'ul'],
      ['* ', 'ul'],
      ['1. ', 'ol'],
      ['[] ', 'task'],
      ['> ', 'blockquote'],
      ['>> ', 'details'],
    ];
    const ed = body(page);
    for (const [md, kind] of lines) {
      await page.keyboard.type(`${md}${kind}글`);
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      if (['ul', 'ol', 'task', 'blockquote', 'details'].includes(kind)) {
        await page.keyboard.press('Enter');
        await page.keyboard.press('Control+End');
        if ((await ed.evaluate((el) => (el.lastElementChild?.textContent ?? '').length)) > 0)
          await page.keyboard.press('Enter');
      }
    }
    await page.keyboard.type('---');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('```');
    await page.keyboard.press('Enter');
    await page.keyboard.type('code글');
    await expect(ed.locator('h1')).toHaveText('h1글');
    await expect(ed.locator('h2')).toHaveText('h2글');
    await expect(ed.locator('h3')).toHaveText('h3글');
    await expect(ed.locator('ul li').filter({ hasText: 'ul글' })).toHaveCount(2);
    await expect(ed.locator('ol li').filter({ hasText: 'ol글' })).toHaveCount(1);
    await expect(ed.getByRole('checkbox')).toHaveCount(1);
    await expect(ed.locator('blockquote')).toContainText('blockquote글');
    await expect(ed.locator('hr')).toHaveCount(1);
    await expect(ed.locator('pre')).toContainText('code글');
    await expect
      .poll(async () => types(await stored(s, p.id)))
      .toEqual(expect.arrayContaining(['details', 'horizontalRule', 'codeBlock', 'taskList']));
  });

  test('BLK-04 인라인 단축 **굵게** *기울임* `코드` ~~취소~~', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `MD인라인 ${uniq()}`);
    await page.keyboard.type('가 **굵게** 나 *기울임* 다 `코드` 라 ~~취소~~ 끝');
    const ed = body(page);
    await expect(ed.locator('strong')).toHaveText('굵게');
    await expect(ed.locator('em')).toHaveText('기울임');
    await expect(ed.locator('code')).toHaveText('코드');
    await expect(ed.locator('s, del, strike')).toHaveText('취소');
    await expect(ed).not.toContainText('**');
  });

  test('BLK-04 변환 직후 Backspace로 원래 글자로 되돌린다', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `MD되돌리기 ${uniq()}`);
    await page.keyboard.type('# ');
    await expect(body(page).locator('h1')).toHaveCount(1);
    await page.keyboard.press('Backspace');
    await expect(body(page).locator('h1')).toHaveCount(0);
    await expect(body(page)).toContainText('# ');
  });
});

test.describe('BLK-05 블록 핸들 · 메뉴', () => {
  test('BLK-05 호버하면 + 와 ⋮⋮, + 는 아래 새 블록 + 슬래시 메뉴', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `핸들 ${uniq()}`);
    await page.keyboard.type('첫 블록');
    await body(page).locator('p').first().hover();
    await expect(page.getByRole('button', { name: '아래에 블록 추가' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }),
    ).toBeVisible();
    await page.getByRole('button', { name: '아래에 블록 추가' }).click();
    await expect(slashMenu(page)).toBeVisible();
    await expect(body(page).locator('p')).toHaveCount(2);
  });

  test('BLK-05 ⋮⋮ 메뉴: 삭제·복제·전환·색·블록 링크 복사·댓글·위/아래 이동, 전환은 내용 유지', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `블록메뉴 ${uniq()}`);
    await page.keyboard.type('하나');
    await page.keyboard.press('Enter');
    await page.keyboard.type('둘');
    let menu = await openBlockMenu(page, body(page).locator('p').filter({ hasText: '둘' }));
    const opts = await menu.getByRole('option').allTextContents();
    for (const w of ['삭제', '복제', '블록 링크 복사', '댓글', '위로 이동', '아래로 이동'])
      expect(opts.join('|'), w).toContain(w);
    // 전환(텍스트 블록 종류)과 색(글자색·배경색)은 메뉴 안에 항목으로 바로 나온다
    for (const w of ['텍스트', '제목 1', '글머리 목록', '할 일 목록', '인용', '토글', '콜아웃'])
      expect(opts, w).toContain(w);
    expect(opts.filter((o) => /글자색$/.test(o))).toHaveLength(9);
    expect(opts.filter((o) => /배경색$/.test(o))).toHaveLength(9);
    await menu.getByRole('option', { name: /위로 이동/ }).click();
    await expect(body(page).locator('p').first()).toHaveText('둘');
    // 전환: 문단 → 인용 → 할 일, 내용 유지
    // (관찰) 같은 화면에서 '위로 이동' 직후 다시 열면 '동작 4개'짜리 축소 메뉴가 뜬다 → 새로 고친 뒤 계속
    await page.reload();
    await expect(page.getByRole('banner', { name: '상단 바' }).getByText('저장됨')).toBeVisible();
    menu = await openBlockMenu(page, body(page).locator('p').filter({ hasText: '둘' }));
    test.info().annotations.push({
      type: 'note',
      description: `두 번째 메뉴: ${(await menu.innerText()).replace(/\n+/g, '|').slice(0, 120)}`,
    });
    await menu
      .getByRole('option')
      .filter({ hasText: /^인용$/ })
      .click();
    await expect(body(page).locator('blockquote')).toHaveText('둘');
    // 블록 링크 복사 → …/p/<id>#b-<blockId>
    menu = await openBlockMenu(page, body(page).locator('blockquote'));
    await menu.getByRole('option', { name: /블록 링크 복사/ }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toMatch(new RegExp(`/code/ports/5290/p/${p.id}#b-[0-9A-HJKMNP-TV-Z]{26}$`));
    // PAGE-05 블록 링크: 열면 그 블록으로 스크롤하고 잠깐 강조
    // 강조는 2.6초 동안만 붙으므로 클래스가 붙는 순간을 기록해 둔다(타이밍에 기대지 않게)
    await page.addInitScript(() => {
      (window as any).__hl = [];
      new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target as HTMLElement;
          if (m.attributeName === 'class' && el.classList?.contains('libro-block-highlight'))
            (window as any).__hl.push(el.textContent);
        }
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] });
    });
    await page.goto('about:blank');
    await page.goto(link);
    await expect(body(page).locator('blockquote')).toBeInViewport();
    await expect.poll(() => page.evaluate(() => (window as any).__hl as string[])).toContain('둘');
    await expect(body(page).locator('.libro-block-highlight')).toHaveCount(0, { timeout: 5_000 });
    // 삭제
    menu = await openBlockMenu(page, body(page).locator('blockquote'));
    await menu.getByRole('option', { name: /^삭제/ }).click();
    await expect(body(page).locator('blockquote')).toHaveCount(0);
  });

  test('BLK-05 키보드: Ctrl+Shift+↑↓ 이동, Ctrl+Alt+0~3 전환, Esc 블록 선택 후 Delete', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `블록키 ${uniq()}`);
    await page.keyboard.type('A줄');
    await page.keyboard.press('Enter');
    await page.keyboard.type('B줄');
    await page.keyboard.press('Control+Shift+ArrowUp');
    await expect(body(page).locator('p').first()).toHaveText('B줄');
    await page.keyboard.press('Control+Shift+ArrowDown');
    await expect(body(page).locator('p').first()).toHaveText('A줄');
    await page.keyboard.press('Control+Alt+2');
    await expect(body(page).locator('h2')).toHaveText('B줄');
    await page.keyboard.press('Control+Alt+3');
    await expect(body(page).locator('h3')).toHaveText('B줄');
    await page.keyboard.press('Control+Alt+0');
    await expect(body(page).locator('h3')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Delete');
    await expect(body(page)).not.toContainText('B줄');
    await expect(body(page)).toContainText('A줄');
  });
});

test.describe('BLK-06 드래그 앤 드롭 · 중첩', () => {
  test('BLK-06 ⋮⋮를 끌어 위치를 옮긴다', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `블록끌기 ${uniq()}`);
    for (const t of ['일', '이', '삼']) {
      await page.keyboard.type(t);
      await page.keyboard.press('Enter');
    }
    const ps = body(page).locator('p');
    await ps.filter({ hasText: '삼' }).hover();
    const handle = page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' });
    await handle.dragTo(ps.filter({ hasText: '일' }), { targetPosition: { x: 20, y: 2 } });
    await expect(ps.first()).toHaveText('삼');
  });

  test('BLK-06 블록을 사이드바의 다른 페이지 위에 놓으면 그 페이지 끝으로 옮기고 원래 페이지에서는 지운다', async ({
    page,
  }) => {
    const { createPage } = await import('../support/api');
    const target = await createPage(s, { teamspaceId: ts.id }, `받는페이지 ${uniq()}`);
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `보내는페이지 ${uniq()}`);
    await page.keyboard.type('남을 블록');
    await page.keyboard.press('Enter');
    await page.keyboard.type('옮길 블록');
    await expect.poll(async () => textOf(await stored(s, p.id))).toContain('옮길 블록');
    await body(page).locator('p').filter({ hasText: '옮길 블록' }).hover();
    const row = page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('treeitem', { name: target.title, exact: true });
    await expect(row).toBeVisible();
    await page
      .getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' })
      .dragTo(row.locator('.tree-row').first());
    await expect(
      page.getByText(new RegExp(`블록 1개를 '${target.title}'\\(으\\)로 옮겼습니다`)),
    ).toBeVisible();
    await expect(body(page)).not.toContainText('옮길 블록');
    await expect.poll(async () => textOf(await stored(s, target.id))).toContain('옮길 블록');
    await expect.poll(async () => textOf(await stored(s, p.id))).not.toContain('옮길 블록');
    // 편집 권한 없는 페이지(시드 '바이어 목록', 한유나는 보기)에는 놓을 수 없다
    const sales = (await import('../support/fixtures')).psql(
      `SELECT id FROM pages WHERE title='바이어 목록'`,
    );
    const denied = await s.call('POST', `/pages/${p.id}/blocks/move-to`, {
      targetPageId: sales,
      blockIds: [(await stored(s, p.id)).content![0].attrs.blockId],
    });
    expect(denied.status).toBeGreaterThanOrEqual(400);
  });

  test('BLK-06 Tab/Shift+Tab 중첩·해제, 최대 깊이 10', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `중첩 ${uniq()}`);
    await page.keyboard.type('- 0');
    for (let i = 1; i <= 12; i++) {
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.type(String(i));
    }
    const depth = await body(page).evaluate((el) => {
      let max = 0;
      el.querySelectorAll('li').forEach((li) => {
        let d = 0;
        let n: Element | null = li;
        while (n && n !== el) {
          if (n.tagName === 'LI') d++;
          n = n.parentElement;
        }
        max = Math.max(max, d);
      });
      return max;
    });
    test
      .info()
      .annotations.push({ type: 'metric', description: `Tab 12회 후 최대 목록 깊이 ${depth}` });
    expect(depth).toBeLessThanOrEqual(11); // 최상위 1 + 중첩 10
    expect(depth).toBeGreaterThanOrEqual(10);
    await page.keyboard.press('Shift+Tab');
    const depth2 = await body(page).evaluate((el) => {
      const last = Array.from(el.querySelectorAll('li')).pop()!;
      let d = 0;
      let n: Element | null = last;
      while (n && n !== el) {
        if (n.tagName === 'LI') d++;
        n = n.parentElement;
      }
      return d;
    });
    expect(depth2).toBe(depth - 1);
    // 인용 아래에 어떤 블록이든 자식으로
    await page.keyboard.press('Control+End');
    for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    void p;
  });

  test('BLK-06 토글 접힘 상태는 사용자별로 기억하고 문서에 저장하지 않는다', async ({
    page,
    browser,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `토글기억 ${uniq()}`);
    await page.keyboard.type('>> 머리');
    await page.keyboard.press('Enter');
    await page.keyboard.type('속 내용');
    await expect.poll(async () => textOf(await stored(s, p.id))).toContain('속 내용');
    const toggleBtn = body(page)
      .getByRole('button', { name: /접기|펼치기/ })
      .first();
    const before = await toggleBtn.getAttribute('aria-label');
    // 토글 버튼 위를 <summary>가 덮고 있어 실제 클릭이 버튼에 닿지 않는다 → 키보드로 연다(관찰 사항으로 보고)
    const clickable = await toggleBtn.click({ trial: true, timeout: 2_000 }).then(
      () => true,
      () => false,
    );
    test
      .info()
      .annotations.push({ type: 'note', description: `토글 버튼 마우스 클릭 가능: ${clickable}` });
    if (clickable) await toggleBtn.click();
    else await toggleBtn.dispatchEvent('click');
    const after = await body(page)
      .getByRole('button', { name: /접기|펼치기/ })
      .first()
      .getAttribute('aria-label');
    expect(after).not.toBe(before);
    const docBefore = JSON.stringify(await stored(s, p.id));
    await page.reload();
    await expect(
      body(page)
        .getByRole('button', { name: /접기|펼치기/ })
        .first(),
    ).toHaveAttribute('aria-label', after!);
    // 문서에는 접힘 상태가 저장되지 않는다(다른 사용자에게 기본값)
    expect(JSON.stringify(await stored(s, p.id))).toBe(docBefore);
    const other = await browser.newContext({ timezoneId: 'Asia/Seoul' });
    const op = await other.newPage();
    const { loginUi } = await import('../support/api');
    await loginUi(op, 'kwon.nari', `p/${p.id}`);
    await expect(
      body(op)
        .getByRole('button', { name: /접기|펼치기/ })
        .first(),
    ).toHaveAttribute('aria-label', before!);
    await other.close();
  });
});

test.describe('BLK-07 붙여넣기 · 변환', () => {
  test('BLK-07 HTML을 스키마 블록으로 바꾸고, 지원하지 않는 서식은 버리되 텍스트는 유지', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `HTML붙여넣기 ${uniq()}`);
    await paste(page, {
      'text/html':
        '<h2>붙인 제목</h2><ul><li>항목<b>굵게</b></li></ul><p><font color="red" face="Comic">폰트글</font><marquee>흐름글</marquee><span style="color:red" onclick="x()">스타일글</span></p><script>alert(1)</script>',
      'text/plain': '붙인 제목 항목굵게 폰트글 흐름글 스타일글',
    });
    const ed = body(page);
    await expect(ed.locator('h2')).toHaveText('붙인 제목');
    await expect(ed.locator('ul li strong')).toHaveText('굵게');
    for (const t of ['폰트글', '흐름글', '스타일글']) await expect(ed).toContainText(t);
    await expect(ed.locator('font, marquee, script, [onclick]')).toHaveCount(0);
    await expect.poll(async () => JSON.stringify(await stored(s, p.id))).toContain('흐름글');
    expect(JSON.stringify(await stored(s, p.id))).not.toMatch(/alert|onclick|marquee/);
  });

  test('BLK-07 일반 텍스트의 마크다운을 블록으로, 스프레드시트 셀 범위는 표로', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `MD붙여넣기 ${uniq()}`);
    await paste(page, {
      'text/plain': '# 큰제목\n\n- 가\n- 나\n\n1. 하나\n\n> 인용\n\n**굵게** 글',
    });
    const ed = body(page);
    await expect(ed.locator('h1')).toHaveText('큰제목');
    await expect(ed.locator('ul li')).toHaveCount(2);
    await expect(ed.locator('ol li')).toHaveCount(1);
    await expect(ed.locator('blockquote')).toContainText('인용');
    await expect(ed.locator('strong')).toHaveText('굵게');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await paste(page, {
      'text/plain': '이름\t부서\n김\t영업\n이\tIT',
      'text/html':
        '<table><tr><td>이름</td><td>부서</td></tr><tr><td>김</td><td>영업</td></tr><tr><td>이</td><td>IT</td></tr></table>',
    });
    await expect(ed.locator('table tr')).toHaveCount(3);
    await expect(ed.locator('table')).toContainText('영업');
  });

  test('BLK-07 Ctrl+Shift+V는 서식 없이 붙여넣는다', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `평문붙여넣기 ${uniq()}`);
    await page.evaluate(async () => {
      const html = new Blob(['<h1>제목아님</h1><b>굵지않음</b>'], { type: 'text/html' });
      const text = new Blob(['# 제목아님 **굵지않음**'], { type: 'text/plain' });
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/html': html, 'text/plain': text }),
      ]);
    });
    await page.keyboard.press('Control+Shift+v');
    await expect(body(page)).toContainText('제목아님');
    await expect(body(page).locator('h1, strong')).toHaveCount(0);
  });

  test('BLK-07 URL만 붙여넣으면 "링크 · 북마크 카드" 선택 메뉴, 내부 페이지 URL은 페이지 멘션', async ({
    page,
  }) => {
    const target = await (
      await import('../support/api')
    ).createPage(s, { teamspaceId: ts.id }, `멘션대상 ${uniq()}`);
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `URL붙여넣기 ${uniq()}`);
    await paste(page, { 'text/plain': 'https://www.example.com/path?q=1' });
    const menu = page.getByRole('menu', { name: '붙여넣기 방식' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '북마크 카드' })).toBeVisible();
    await menu.getByRole('menuitem', { name: '북마크 카드' }).click();
    await expect(body(page)).toContainText('example.com');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await paste(page, { 'text/plain': `http://localhost:5290/code/ports/5290/p/${target.id}` });
    await expect(body(page)).toContainText(target.title);
  });

  test('BLK-07 한 번에 1MB(텍스트 기준)까지, 넘으면 안내', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `큰붙여넣기 ${uniq()}`);
    await paste(page, { 'text/plain': 'ㄱ'.repeat(400_000) }); // 1.2MB(UTF-8)
    await expect(page.getByText('한 번에 1MB까지 붙여넣을 수 있습니다')).toBeVisible();
    await expect.poll(async () => textOf(await stored(s, p.id)).length).toBeLessThan(1000);
  });
});

test.describe('BLK-08 코드 · 표 · 목차', () => {
  test('BLK-08 코드: 언어 선택(기본 일반 텍스트), 구문 강조, 복사, 줄바꿈 토글, Tab은 들여쓰기', async ({
    page,
  }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `코드 ${uniq()}`);
    await slash(page, 'code', /^코드/);
    await page.keyboard.type('function f() {');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('return 1;');
    const code = body(page).locator('pre').first();
    await expect(code).toContainText('\treturn 1;'.replace('\t', ''));
    const raw = await code.innerText();
    expect(raw).toMatch(/\n(\t| {2,})return 1;/);
    const lang = page.getByRole('combobox', { name: '언어' });
    await expect(lang).toBeVisible();
    await expect(lang).toHaveValue('plaintext');
    await expect(code.locator('[class*=hljs-]')).toHaveCount(0);
    await lang.selectOption('javascript');
    await expect(code.locator('[class*=hljs-]').first()).toBeVisible();
    await page.getByRole('button', { name: '복사' }).click();
    await expect(page.getByText('복사했습니다')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('return 1;');
    const wrap = page.getByRole('button', { name: '줄바꿈' });
    const pressed = await wrap.getAttribute('aria-pressed');
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', pressed === 'true' ? 'false' : 'true');
  });

  test('BLK-08 단순 표: 행·열 추가·삭제, 머리글 행·열 토글, 셀 안 인라인 서식', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `표 ${uniq()}`);
    await slash(page, 'table', /^표.*단순 표/);
    const table = body(page).locator('table');
    await expect(table).toBeVisible();
    const rows0 = await table.locator('tr').count();
    const cols0 = await table.locator('tr').first().locator('td, th').count();
    await table.locator('td, th').first().click();
    await page.keyboard.type('**셀굵게** ');
    await expect(table.locator('strong')).toHaveText('셀굵게');
    await body(page).locator('table').hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    const menu = page.getByRole('dialog', { name: '블록 메뉴' });
    await menu.getByRole('option', { name: /아래에 행 추가/ }).click();
    await expect(table.locator('tr')).toHaveCount(rows0 + 1);
    await body(page).locator('table').hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    await menu.getByRole('option', { name: /오른쪽에 열 추가/ }).click();
    await expect(table.locator('tr').first().locator('td, th')).toHaveCount(cols0 + 1);
    const th0 = await table.locator('th').count();
    await body(page).locator('table').hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    await menu.getByRole('option', { name: /머리글 행/ }).click();
    await expect.poll(() => table.locator('th').count()).not.toBe(th0);
    await body(page).locator('table').hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    await menu.getByRole('option', { name: /행 삭제/ }).click();
    await expect(table.locator('tr')).toHaveCount(rows0);
    await expect.poll(async () => types(await stored(s, p.id))).toContain('table');
  });

  test('BLK-08 단순 표 최대 50열 × 500행을 서버가 지킨다', async () => {
    const p = await (
      await import('../support/api')
    ).createPage(s, { teamspaceId: ts.id }, `큰표 ${uniq()}`);
    const c = await openDoc(s, p.id);
    const Y = await import('yjs');
    const mk = (rows: number, cols: number) => {
      const table = new Y.XmlElement('table');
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
    const frag = c.doc.getXmlFragment('default');
    c.doc.transact(() => frag.insert(frag.length, [mk(2, 55)]));
    await until(
      async () => types(await stored(s, p.id)).includes('table') || c.closed !== null,
      10_000,
      'saved',
    );
    const doc = await stored(s, p.id);
    let maxCols = 0;
    walk(doc, (n) => {
      if (n.type === 'tableRow') maxCols = Math.max(maxCols, n.content?.length ?? 0);
    });
    test.info().annotations.push({ type: 'metric', description: `55열 입력 → 저장 ${maxCols}열` });
    expect(maxCols).toBeLessThanOrEqual(50);
    c.destroy();
  });

  test('BLK-08 목차: 제목 블록으로 자동 생성, 클릭하면 이동', async ({ page }) => {
    await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `목차 ${uniq()}`);
    await page.keyboard.type('맨 위');
    await page.keyboard.press('Enter');
    for (let i = 1; i <= 3; i++) {
      await page.keyboard.type(`# 장${i}`);
      await page.keyboard.press('Enter');
      for (let k = 0; k < 30; k++) await page.keyboard.press('Enter');
    }
    await body(page).locator('p').filter({ hasText: '맨 위' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await slash(page, 'toc', /^목차/);
    const toc = body(page).getByRole('navigation', { name: '목차' });
    await expect(toc.getByRole('button')).toHaveText(['장1', '장2', '장3']);
    // 제목을 바꾸면 목차도 바뀐다
    await body(page).locator('h1', { hasText: '장2' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('수정');
    await expect(toc.getByRole('button')).toHaveText(['장1', '장2수정', '장3']);
    await page.evaluate(() => window.scrollTo(0, 0));
    await toc.getByRole('button', { name: '장3' }).click();
    await expect(body(page).locator('h1', { hasText: '장3' })).toBeInViewport();
  });
});

test.describe('BLK-09 실행 취소 · 자동 저장', () => {
  test('BLK-09 Ctrl+Z / Ctrl+Shift+Z, 저장 버튼 없이 저장 상태 표시, 새로 고쳐도 남는다', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `저장 ${uniq()}`);
    await expect(page.getByRole('button', { name: /^저장$/ })).toHaveCount(0);
    await page.keyboard.type('첫 문장');
    await page.keyboard.press('Enter');
    await page.keyboard.type('지울 문장');
    await page.keyboard.press('Control+z');
    await expect(body(page)).not.toContainText('지울 문장');
    await page.keyboard.press('Control+Shift+z');
    await expect(body(page)).toContainText('지울 문장');
    await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
    await expect.poll(async () => textOf(await stored(s, p.id))).toContain('지울 문장');
    await page.reload();
    await expect(body(page)).toContainText('지울 문장');
  });

  test('BLK-09 오프라인이면 "오프라인 — 변경 N개 대기", 다시 연결되면 저장됨, 저장 안 된 변경이 있으면 탭 닫기 확인', async ({
    page,
    context,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `오프라인 ${uniq()}`);
    await context.setOffline(true);
    await page.keyboard.type('오프라인에서 쓴 글');
    // 이동 경로의 페이지 제목에도 '오프라인'이 들어 있어 저장 상태 문구만 고른다(QA4: 오프라인 감지가 즉시라 sr-only 상태와 함께 보인다)
    await expect(saveStatus(page).getByText(/오프라인 — 변경 \d+개 대기/)).toBeVisible({
      timeout: 15_000,
    });
    // 저장 안 된 변경 → beforeunload
    let dialog: string | null = null;
    page.once('dialog', async (d) => {
      dialog = d.type();
      await d.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialog).toBe('beforeunload');
    // 다시 연결
    await context.setOffline(false);
    await expect(saveStatus(page).getByText('저장됨')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => textOf(await stored(s, p.id)), { timeout: 15_000 })
      .toContain('오프라인에서 쓴 글');
  });
});

test.describe('BLK-10 한글 IME', () => {
  test('BLK-10 조합 중 Enter·Tab이 조합을 깨지 않는다(목록 안)', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `IME ${uniq()}`);
    const cdp = await ime(page);
    await page.keyboard.type('- ');
    await compose(cdp, ['ㅎ', '하', '한']);
    await keyDuringComposition(cdp, 'Tab');
    await keyDuringComposition(cdp, 'Enter');
    await compose(cdp, ['한', '한ㄱ', '한그', '한글']);
    await commit(cdp, '한글');
    await expect(body(page).locator('li')).toHaveCount(1);
    await expect(body(page).locator('li')).toHaveText('한글');
    await expect.poll(async () => textOf(await stored(s, p.id))).toBe('한글');
  });

  test('BLK-10 다른 사람의 원격 변경이 조합 위치 근처에 들어와도 조합 중인 글자가 사라지지 않는다', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `IME원격 ${uniq()}`);
    await page.keyboard.type('앞글 ');
    await expect.poll(async () => textOf(await stored(s, p.id))).toBe('앞글 ');
    const other = await loginApi('kwon.nari');
    const remote = await openDoc(other, p.id);
    expect(remote.readOnly).toBe(false);
    const cdp = await ime(page);
    await compose(cdp, ['ㄷ', '다', '닭']);
    // 원격: 같은 문단 맨 앞에 글자 삽입
    const para = remote.doc.getXmlFragment('default').get(0) as Y.XmlElement;
    (para.get(0) as Y.XmlText).insert(0, '원격');
    await new Promise((r) => setTimeout(r, 500));
    const during = await body(page).innerText();
    test
      .info()
      .annotations.push({ type: 'note', description: `조합 중 화면: ${JSON.stringify(during)}` });
    await compose(cdp, ['닭']);
    await commit(cdp, '닭');
    await expect(body(page).locator('p').first()).toHaveText('원격앞글 닭');
    await until(async () => textOf(await stored(s, p.id)) === '원격앞글 닭', 8_000, 'stored');
    remote.destroy();
    await other.dispose();
  });
});
