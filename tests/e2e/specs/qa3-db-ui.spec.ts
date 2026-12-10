import type { Page } from '@playwright/test';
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
import { body } from '../support/editor';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { until } from '../support/realtime';

// QA 3차 — DB-01~08 · TPL-03 화면 (getByRole, 고정 대기 없음, Asia/Seoul)
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
function resetDbLimits() {
  const keys = ['rl:db-*', 'rl:csv*', 'rl:preferences*'].flatMap((p) =>
    redisCli('--scan', '--pattern', p).split('\n').filter(Boolean),
  );
  if (keys.length) redisCli('DEL', ...keys);
}
let owner: Session;
let ed: Session;
let vw: Session;
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('lim.junho');
  ed = await loginApi('han.yuna');
  vw = await loginApi('oh.sungmin');
  ts = await createTeamspace(owner, {
    name: `QA3 DBUI ${uniq()}`,
    visibility: 'closed',
    memberRole: 'edit',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: ['han.yuna', 'oh.sungmin'].map((h) => ({ subjectType: 'user', subjectId: uid(h) })),
  });
});
test.beforeEach(() => resetDbLimits());
test.afterAll(async () => {
  for (const s of [owner, ed, vw]) await s?.dispose();
});

async function seedDb(
  rows: string[],
  props: Array<{ name: string; type: string; config?: unknown }> = [],
  title = `UI DB ${uniq()}`,
  tsId?: string,
) {
  const d = (await owner.call('POST', '/databases', { teamspaceId: tsId ?? ts.id, title })).body
    .database;
  const q = await owner.call('POST', `/databases/${d.id}/query`, { viewId: d.views[0].id });
  await owner.call('POST', `/databases/${d.id}/rows/bulk`, {
    action: 'delete',
    rowIds: q.body.rows.map((r: any) => r.id),
  });
  const P: Record<string, any> = {};
  for (const p of props)
    P[p.name] = (await owner.call('POST', `/databases/${d.id}/properties`, p)).body.property;
  const R: Record<string, string> = {};
  for (const t of rows)
    R[t] = (
      await owner.call('POST', `/databases/${d.id}/rows`, { title: t, templateId: null })
    ).body.row.id;
  return {
    id: d.id as string,
    viewId: d.views[0].id as string,
    titleId: d.properties[0].id as string,
    P,
    R,
    title,
  };
}
const grid = (page: Page) => page.getByRole('grid');
const cell = (page: Page, rowTitle: string, col: number) =>
  page.locator(`[role="row"][data-row-title="${rowTitle}"] [aria-colindex="${col}"]`);
const focusedCell = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.cell ?? null);
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return a
      ? `${a.getAttribute('role') ?? a.tagName}:${a.getAttribute('aria-label') ?? a.textContent?.trim().slice(0, 30)}`
      : '';
  });

test.describe('DB-01 화면', () => {
  test('DB-01 /table·/board 슬래시 명령으로 인라인 DB가 생기고 트리에는 없으며, /database는 사이드바 하위 페이지 DB', async ({
    page,
  }) => {
    const host = await createPage(owner, { teamspaceId: ts.id }, `슬래시 DB ${uniq()}`);
    await loginUi(page, 'lim.junho', `p/${host.id}`);
    await expect(body(page)).toHaveAttribute('contenteditable', 'true');
    await body(page).click();
    await page.keyboard.type('/table');
    await expect(
      page.getByRole('listbox', { name: '블록 추가' }).getByRole('option').first(),
    ).toHaveText(/표 보기 데이터베이스/);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('grid')).toBeVisible();
    await expect(page.getByRole('grid').getByRole('row')).toHaveCount(4); // 머리 + 빈 행 3
    await page.keyboard.press('Escape');
    await body(page).press('End');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/board');
    await expect(
      page.getByRole('listbox', { name: '블록 추가' }).getByRole('option').first(),
    ).toHaveText(/보드 보기 데이터베이스/);
    await page.keyboard.press('Enter');
    await until(
      async () =>
        Number(psql(`SELECT count(*) FROM pages WHERE parent_id='${host.id}' AND is_inline_db`)) ===
        2,
      8_000,
      'two inline dbs',
    );
    // 트리: 호스트 아래 숨김 하위
    const tree = (await owner.call('GET', `/teamspaces/${ts.id}/tree?parentId=${host.id}`)).body
      .items;
    expect(tree).toHaveLength(0);
    const boardView = psql(
      `SELECT v.type FROM db_views v JOIN pages p ON p.id=v.database_id WHERE p.parent_id='${host.id}' AND p.is_inline_db ORDER BY p.created_at DESC LIMIT 1`,
    );
    expect(boardView).toBe('board');
  });
});

test.describe('DB-03 표 키보드', () => {
  test('DB-03 표 탭 정지(보기 탭 → 첫 셀 Tab 횟수), 방향키·Enter 편집·Esc 취소·Tab 다음 셀·Enter 확정', async ({
    page,
  }) => {
    const d = await seedDb(
      ['가', '나', '다'],
      [
        { name: '메모', type: 'text' },
        { name: '수', type: 'number' },
      ],
    );
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await expect(grid(page)).toBeVisible();
    await expect(cell(page, '다', 1)).toBeVisible();
    await page.getByRole('tab', { name: '표' }).focus();
    const path: string[] = [];
    let n = 0;
    for (; n < 40; n++) {
      if (await focusedCell(page)) break;
      await page.keyboard.press('Tab');
      path.push(await focusedName(page));
    }
    test.info().annotations.push({ type: 'tab-count', description: `${n}회: ${path.join(' → ')}` });
    console.log(`[DB-03] 보기 탭에서 첫 셀까지 Tab ${n}회: ${path.join(' → ')}`);
    expect(await focusedCell(page)).toBe(`${d.R['가']}:0`);
    expect(n).toBeLessThanOrEqual(15);
    // 방향키
    await page.keyboard.press('ArrowRight');
    expect(await focusedCell(page)).toBe(`${d.R['가']}:1`);
    await page.keyboard.press('ArrowDown');
    expect(await focusedCell(page)).toBe(`${d.R['나']}:1`);
    // Enter 편집 → 입력 → Esc 취소(값 없음 그대로)
    await page.keyboard.press('Enter');
    const editor = page.getByRole('textbox', { name: '메모 편집: 나' });
    await expect(editor).toBeFocused();
    await page.keyboard.type('취소될 값');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    expect(await focusedCell(page)).toBe(`${d.R['나']}:1`);
    await expect(cell(page, '나', 2)).not.toContainText('취소될 값');
    // Enter 편집 → Tab으로 확정 + 다음 셀(수)
    await page.keyboard.press('Enter');
    await page.keyboard.type('남을 값');
    await page.keyboard.press('Tab');
    await until(async () => (await focusedCell(page)) === `${d.R['나']}:2`, 3_000, 'tab next');
    await expect(cell(page, '나', 2)).toContainText('남을 값');
    // 글자를 바로 치면 편집 시작, Enter로 확정 후 아래 행
    await page.keyboard.type('42');
    await page.keyboard.press('Enter');
    await until(async () => (await focusedCell(page)) === `${d.R['다']}:2`, 3_000, 'enter down');
    await expect(cell(page, '나', 3)).toContainText('42');
    await until(
      async () =>
        (await owner.call('GET', `/databases/${d.id}/rows/${d.R['나']}`)).body.row.values[
          d.P['수'].id
        ] === 42,
      5_000,
      'saved',
    );
    // Shift+Tab 이전 셀
    await page.keyboard.press('Shift+Tab');
    expect(await focusedCell(page)).toBe(`${d.R['다']}:1`);
  });

  test('DB-03 Shift+Space 행 선택, Ctrl+A 전체 선택, Esc 선택 해제, Shift+F10 행 메뉴, Shift+Enter 행 열기', async ({
    page,
  }) => {
    const d = await seedDb(['일', '이', '삼']);
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await cell(page, '일', 1).click();
    await page.keyboard.press('Shift+Space');
    await expect(page.locator(`[role="row"][data-row-title="일"]`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('region', { name: '선택한 행 동작' })).toBeVisible();
    await page.keyboard.press('Control+a');
    await expect(page.getByText('3개 선택됨').first()).toBeAttached();
    for (const t of ['일', '이', '삼'])
      await expect(page.locator(`[role="row"][data-row-title="${t}"]`)).toHaveAttribute(
        'aria-selected',
        'true',
      );
    await page.keyboard.press('Escape');
    await expect(page.locator(`[role="row"][aria-selected="true"]`)).toHaveCount(0);
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: '행 메뉴: 일' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '위에 행 삽입' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await cell(page, '일', 1).focus();
    await page.keyboard.press('Shift+Enter');
    await expect(page.getByRole('dialog', { name: /행 페이지/ })).toBeVisible();
  });

  test('DB-03 위·아래 행 삽입은 그 자리에 들어간다(화면 행 메뉴)', async ({ page }) => {
    const d = await seedDb(['첫째', '둘째', '셋째']);
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await cell(page, '둘째', 1).click();
    await page.keyboard.press('Shift+F10');
    await page
      .getByRole('menu', { name: '행 메뉴: 둘째' })
      .getByRole('menuitem', { name: '위에 행 삽입' })
      .click();
    await until(
      async () =>
        (await owner.call('POST', `/databases/${d.id}/query`, { viewId: d.viewId })).body.total ===
        4,
      5_000,
      'row added',
    );
    const order = (
      await owner.call('POST', `/databases/${d.id}/query`, { viewId: d.viewId })
    ).body.rows.map((r: any) => r.title || '(빈)');
    await page.reload();
    await expect(grid(page)).toBeVisible();
    const shown = await page
      .locator('[role="grid"] [role="row"][data-row-title]')
      .evaluateAll((els) =>
        els
          .sort(
            (a, b) =>
              Number(a.getAttribute('aria-rowindex')) - Number(b.getAttribute('aria-rowindex')),
          )
          .map((e) => e.getAttribute('data-row-title') || '(빈)'),
      );
    console.log('[DB-03] 위에 삽입 결과', JSON.stringify({ server: order, shown }));
    expect({ server: order, shown }).toEqual({
      server: ['첫째', '(빈)', '둘째', '셋째'],
      shown: ['첫째', '(빈)', '둘째', '셋째'],
    });
  });

  test('DB-03 가상 스크롤: 300행에서 ↓·PageDown으로 내려가도 활성 셀 포커스 유지, 휠 스크롤로 멀어져도 활성 행은 그려 둔다', async ({
    page,
  }) => {
    const csv = `이름,번호\n${Array.from({ length: 300 }, (_, i) => `행${String(i).padStart(3, '0')},${i}`).join('\n')}\n`;
    const up = await owner.ctx.fetch(`${API}/databases/csv-uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'text/csv' },
      data: Buffer.from(csv),
    });
    const upId = (await up.json()).uploadId;
    const imp = await owner.call('POST', '/databases/import', {
      teamspaceId: ts.id,
      title: `가상스크롤 ${uniq()}`,
      uploadId: upId,
      titleIndex: 0,
      columns: [{ index: 1, name: '번호', type: 'number' }],
    });
    const dbId = imp.body.databaseId;
    await loginUi(page, 'lim.junho', `p/${dbId}`);
    await cell(page, '행000', 1).click();
    const rowCount = await page.locator('[role="grid"] [role="row"][data-row-title]').count();
    expect(rowCount).toBeLessThan(120); // 가상 스크롤: 300행을 다 그리지 않는다
    for (let i = 0; i < 12; i++) await page.keyboard.press('PageDown');
    await until(
      async () =>
        (await page.evaluate(() =>
          (document.activeElement as HTMLElement)
            ?.closest('[role="row"]')
            ?.getAttribute('data-row-title'),
        )) === '행120',
      5_000,
      'pagedown focus',
    );
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    expect(
      await page.evaluate(() =>
        (document.activeElement as HTMLElement)
          ?.closest('[role="row"]')
          ?.getAttribute('data-row-title'),
      ),
    ).toBe('행125');
    // 휠로 맨 위로 — 포커스는 그대로(활성 행은 DOM에 남는다)
    await page.locator('[role="grid"]').hover();
    await page.mouse.wheel(0, -20_000);
    await until(
      async () => (await page.locator('[role="row"][data-row-title="행000"]').count()) === 1,
      5_000,
      'scrolled top',
    );
    const st = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement;
      return {
        connected: a.isConnected,
        row: a.closest('[role="row"]')?.getAttribute('data-row-title'),
        cell: !!a.dataset.cell,
      };
    });
    expect(st).toEqual({ connected: true, row: '행125', cell: true });
    await page.keyboard.press('ArrowDown');
    expect(
      await page.evaluate(() =>
        (document.activeElement as HTMLElement)
          ?.closest('[role="row"]')
          ?.getAttribute('data-row-title'),
      ),
    ).toBe('행126');
  });

  test('DB-03 열 폭(Ctrl+→ +16px)·순서·숨김·계산 행(합계)이 저장되어 새로 고친 뒤에도 같다', async ({
    page,
  }) => {
    const d = await seedDb(
      ['a', 'b'],
      [
        { name: '금액', type: 'number' },
        { name: '비고', type: 'text' },
      ],
    );
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['a']}/values`, {
      values: { [d.P['금액'].id]: 100 },
    });
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['b']}/values`, {
      values: { [d.P['금액'].id]: 250 },
    });
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    const head = page
      .getByRole('columnheader')
      .filter({ hasText: '금액' })
      .getByRole('button', { name: '금액' });
    const sep = page.getByRole('separator', { name: '열 폭: 금액' });
    const w0 = Number(await sep.getAttribute('aria-valuenow'));
    await head.focus();
    await page.keyboard.press('Control+ArrowRight');
    await expect(sep).toHaveAttribute('aria-valuenow', String(w0 + 16));
    // 순서: 속성 메뉴 "오른쪽으로 이동"
    await head.click();
    const pm = page.getByRole('dialog', { name: '속성 메뉴: 금액' });
    await pm.getByRole('button', { name: '오른쪽으로 이동' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('columnheader').nth(1)).toContainText('비고');
    // 숨김: 비고
    await page
      .getByRole('columnheader')
      .filter({ hasText: '비고' })
      .getByRole('button', { name: '비고' })
      .click();
    await page
      .getByRole('dialog', { name: '속성 메뉴: 비고' })
      .getByRole('button', { name: '열 숨기기' })
      .click();
    await expect(page.getByRole('columnheader').filter({ hasText: '비고' })).toHaveCount(0);
    // 계산 행: 금액 합계
    const calcRow = page.getByRole('group', { name: '계산 행' });
    await calcRow.getByRole('button', { name: /금액 계산/ }).click();
    await page
      .getByRole('menuitemradio', { name: '합계' })
      .or(page.getByRole('menuitem', { name: '합계' }))
      .first()
      .click();
    await expect(calcRow).toContainText('350');
    await page.reload();
    await expect(page.getByRole('separator', { name: '열 폭: 금액' })).toHaveAttribute(
      'aria-valuenow',
      String(w0 + 16),
    );
    await expect(page.getByRole('columnheader').filter({ hasText: '비고' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: '계산 행' })).toContainText('350');
  });
});

test.describe('DB-04 보드 화면', () => {
  async function boardDb() {
    const d = await seedDb(
      ['카드1', '카드2', '카드3', '없음카드'],
      [
        {
          name: '단계',
          type: 'select',
          config: {
            options: [
              { id: 'todo', name: '할것', color: 'gray' },
              { id: 'doing', name: '하는중', color: 'blue' },
            ],
          },
        },
      ],
    );
    for (const t of ['카드1', '카드2', '카드3'])
      await owner.call('PATCH', `/databases/${d.id}/rows/${d.R[t]}/values`, {
        values: { [d.P['단계'].id]: 'todo' },
      });
    const v = (
      await owner.call('POST', `/databases/${d.id}/views`, {
        name: '보드',
        type: 'board',
        config: { boardGroupProp: d.P['단계'].id },
      })
    ).body.view;
    return { ...d, board: v.id as string };
  }
  const val = async (dbId: string, rowId: string, pid: string) =>
    (await owner.call('GET', `/databases/${dbId}/rows/${rowId}`)).body.row.values[pid] ?? null;

  test('DB-04 열마다 카드 개수·"값 없음" 열, 카드 끌어 다른 열로 → 값 변경, 열 접기', async ({
    page,
  }) => {
    const d = await boardDb();
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await page.getByRole('tab', { name: '보드' }).click();
    await expect(page.getByRole('region', { name: '할것 열, 카드 3개' })).toBeVisible();
    await expect(page.getByRole('region', { name: '하는중 열, 카드 0개' })).toBeVisible();
    await expect(page.getByRole('region', { name: '값 없음 열, 카드 1개' })).toBeVisible();
    await page
      .getByRole('button', { name: /^카드2, 할것 열/ })
      .dragTo(page.getByRole('region', { name: /^하는중 열/ }));
    await until(
      async () => (await val(d.id, d.R['카드2']!, d.P['단계'].id)) === 'doing',
      5_000,
      'drag value',
    );
    await expect(page.getByRole('region', { name: '하는중 열, 카드 1개' })).toBeVisible();
    await page
      .getByRole('button', { name: /^없음카드, 값 없음 열/ })
      .dragTo(page.getByRole('region', { name: /^할것 열/ }));
    await until(
      async () => (await val(d.id, d.R['없음카드']!, d.P['단계'].id)) === 'todo',
      5_000,
      'drag from empty',
    );
    // 열 접기
    await page.getByRole('button', { name: '열 메뉴: 하는중' }).click();
    await page.getByRole('menuitem', { name: '열 접기' }).click();
    await expect(page.getByRole('button', { name: '열 펼치기: 하는중' })).toBeVisible();
    await expect(page.getByRole('region', { name: /^하는중 열/ })).toHaveCount(0);
    await page.reload();
    await page.getByRole('tab', { name: '보드' }).click();
    await expect(page.getByRole('button', { name: '열 펼치기: 하는중' })).toBeVisible();
  });

  test('DB-04 키보드: ↑↓ 같은 열, Alt+↓ 같은 열 안 순서 이동(포커스 유지·보기에 저장), 카드 메뉴 "다른 열로 이동"', async ({
    page,
  }) => {
    const d = await boardDb();
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await page.getByRole('tab', { name: '보드' }).click();
    const c1 = page.getByRole('button', { name: /^카드1, 할것 열 1\/3/ });
    await c1.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('button', { name: /^카드2, 할것 열 2\/3/ })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    const moveReq = page
      .waitForRequest((r) => r.url().includes('/move-row'), { timeout: 5_000 })
      .catch(() => null);
    await page.keyboard.press('Alt+ArrowDown');
    const mr = await moveReq;
    console.log(
      '[DB-04] Alt+↓ move-row 요청:',
      mr ? mr.postData() : '없음',
      'server:',
      (
        await owner.call('POST', `/databases/${d.id}/query`, { viewId: d.board, groupKey: 'todo' })
      ).body.rows
        .map((r: any) => r.title)
        .join(),
    );
    await expect(page.getByRole('button', { name: /^카드1, 할것 열 2\/3/ })).toBeFocused();
    await expect(page.getByText('아래로 옮겼습니다')).toBeAttached();
    await until(
      async () =>
        (
          await owner.call('POST', `/databases/${d.id}/query`, {
            viewId: d.board,
            groupKey: 'todo',
          })
        ).body.rows
          .map((r: any) => r.title)
          .join() === '카드2,카드1,카드3',
      5_000,
      'order saved',
    );
    // 표 보기 순서는 그대로(보기별)
    expect(
      (await owner.call('POST', `/databases/${d.id}/query`, { viewId: d.viewId })).body.rows
        .map((r: any) => r.title)
        .slice(0, 2),
    ).toEqual(['카드1', '카드2']);
    await page.getByRole('button', { name: '카드 메뉴: 카드3' }).click();
    // 카드 메뉴의 "다른 열로 이동"은 하위 메뉴가 아니라 묶음 이름 + 바로 열 항목(QA4에서 바뀐 UI)
    await expect(page.getByRole('menu').getByText('다른 열로 이동')).toBeVisible();
    await page.getByRole('menuitem', { name: '하는중' }).click();
    await until(
      async () => (await val(d.id, d.R['카드3']!, d.P['단계'].id)) === 'doing',
      5_000,
      'menu move',
    );
  });
});

test.describe('DB-05 화면', () => {
  test('DB-05 편집 미만(보기 권한) 화면: 정렬을 바꾸면 내 화면에만 적용 + "초기화", 서버 보기는 그대로, 새로 고치면 사라짐 · 편집 컨트롤 없음', async ({
    page,
  }) => {
    const vts = await createTeamspace(owner, {
      name: `QA3 보기 ${uniq()}`,
      visibility: 'closed',
      memberRole: 'view',
    });
    await owner.call('POST', `/teamspaces/${vts.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('oh.sungmin') }],
    });
    const d = await seedDb(
      ['나중', '먼저'],
      [{ name: '순번', type: 'number' }],
      `보기DB ${uniq()}`,
      vts.id,
    );
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['나중']}/values`, {
      values: { [d.P['순번'].id]: 2 },
    });
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['먼저']}/values`, {
      values: { [d.P['순번'].id]: 1 },
    });
    const myRole = (await vw.call('GET', `/pages/${d.id}`)).body.myRole;
    test.skip(myRole !== 'view', `보기 권한 준비 실패(${myRole})`);
    await loginUi(page, 'oh.sungmin', `p/${d.id}`);
    await expect(grid(page)).toBeVisible();
    await expect(page.getByRole('button', { name: '새로 만들기' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '속성 추가' })).toHaveCount(0);
    await expect(cell(page, '나중', 1)).toHaveAttribute('aria-readonly', 'true');
    await cell(page, '나중', 1).click();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: /편집:/ })).toHaveCount(0);
    const patches: string[] = [];
    page.on(
      'request',
      (r) => r.method() === 'PATCH' && r.url().includes('/views/') && patches.push(r.url()),
    );
    await page.getByRole('button', { name: '정렬' }).click();
    await page
      .getByRole('dialog', { name: '정렬' })
      .getByRole('button', { name: '정렬 추가' })
      .click();
    await page
      .getByRole('dialog', { name: '정렬' })
      .getByLabel('정렬 속성')
      .last()
      .selectOption({ label: '순번' })
      .catch(async () => {
        await page
          .getByRole('dialog', { name: '정렬' })
          .getByRole('combobox', { name: '정렬 속성' })
          .last()
          .click();
        await page.getByRole('option', { name: '순번' }).click();
      });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '초기화' })).toBeVisible();
    await expect(
      page.getByText('보기 권한만 있어 내 화면에서만 바뀝니다(저장 안 됨)'),
    ).toBeVisible();
    expect(patches).toEqual([]);
    expect(
      (await owner.call('GET', `/databases/${d.id}`)).body.views[0].config.sorts ?? [],
    ).toEqual([]);
    await page.getByRole('button', { name: '초기화' }).click();
    await expect(page.getByRole('button', { name: '초기화' })).toHaveCount(0);
  });
});

test.describe('DB-06 행 = 페이지 화면', () => {
  test('DB-06 행을 열면 옆 패널(기본): 위 속성 목록 + 아래 본문 편집기 · 가운데 창으로 바꾸면 서버 설정에 저장돼 다른 브라우저에서도 가운데 창 · 전체 페이지', async ({
    page,
    browser,
  }) => {
    await ed.call('PATCH', '/me/preferences', { rowOpenMode: 'side' });
    const d = await seedDb(['행열기'], [{ name: '상태값', type: 'text' }]);
    await loginUi(page, 'han.yuna', `p/${d.id}`);
    await cell(page, '행열기', 1).click();
    await page.keyboard.press('Shift+Enter');
    const peek = page.getByRole('dialog', { name: '행 페이지: 행열기' });
    await expect(peek).toBeVisible();
    await expect(peek).not.toHaveAttribute('aria-modal', 'true');
    await expect(peek.getByText('상태값')).toBeVisible();
    await expect(peek.getByRole('textbox', { name: /본문$/ })).toBeVisible();
    // 속성이 본문보다 위
    const yProp = (await peek.getByText('상태값').boundingBox())!.y;
    const yBody = (await peek.getByRole('textbox', { name: /본문$/ }).boundingBox())!.y;
    expect(yProp).toBeLessThan(yBody);
    await peek.getByRole('button', { name: '여는 방식' }).click();
    await page.getByRole('menuitemradio', { name: '가운데 창으로 열기' }).click();
    await expect(page.getByRole('dialog', { name: '행 페이지: 행열기' })).toHaveAttribute(
      'aria-modal',
      'true',
    );
    await until(
      async () => (await ed.call('GET', '/me/preferences')).body.rowOpenMode === 'center',
      5_000,
      'pref saved',
    );
    // 다른 컨텍스트(다른 기기)
    const ctx2 = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    const p2 = await ctx2.newPage();
    try {
      await loginUi(p2, 'han.yuna', `p/${d.id}`);
      await cell(p2, '행열기', 1).click();
      await p2.keyboard.press('Shift+Enter');
      await expect(p2.getByRole('dialog', { name: '행 페이지: 행열기' })).toHaveAttribute(
        'aria-modal',
        'true',
      );
      // Esc로 닫으면 연 셀로 포커스
      await p2.keyboard.press('Escape');
      await expect(p2.getByRole('dialog', { name: /행 페이지/ })).toHaveCount(0);
      // QA6: aria-colindex는 1부터, data-cell 열 번호는 0부터 → 누른 셀(aria-colindex=1)은 data-cell ":0"
      const opened = await cell(p2, '행열기', 1).getAttribute('data-cell');
      expect(opened).toBe(`${d.R['행열기']}:0`);
      await expect
        .poll(() => focusedCell(p2), { message: '가운데 창을 닫으면 연 셀로 포커스(06 §5.6)' })
        .toBe(opened);
    } finally {
      await ctx2.close();
    }
    // 전체 페이지
    await page
      .getByRole('dialog', { name: '행 페이지: 행열기' })
      .getByRole('button', { name: '전체 페이지로 열기' })
      .click();
    await expect(page).toHaveURL(new RegExp(`p/${d.R['행열기']}`));
    await expect(page.getByRole('textbox', { name: /본문$/ })).toBeVisible();
    await ed.call('PATCH', '/me/preferences', { rowOpenMode: 'side' });
  });

  test('DB-06 행 템플릿(TPL-03) 고르기 → 본문·속성 기본값을 채운다(새 행 메뉴)', async ({
    page,
  }) => {
    const d = await seedDb([], [{ name: '담당', type: 'person' }]);
    await owner.call('POST', `/databases/${d.id}/row-templates`, {
      name: '회의 행',
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '안건 목록' }] }],
      },
      defaultValues: { [d.P['담당'].id]: '$me' },
    });
    await loginUi(page, 'han.yuna', `p/${d.id}`);
    await page
      .getByRole('button', { name: /템플릿으로 새 행|새로 만들기 메뉴|새 행 메뉴/ })
      .first()
      .click();
    await page.getByRole('menu').getByRole('menuitem', { name: '회의 행' }).first().click();
    const peek = page.getByRole('dialog', { name: /행 페이지/ });
    await expect(peek).toBeVisible();
    await expect(peek.getByRole('textbox', { name: /본문$/ })).toContainText('안건 목록');
    await expect.soft(peek, '새 행을 만든 직후 옆 패널의 사람 값').toContainText('한유나');
    // 다시 열면?
    await page.reload();
    await page.locator('[role="row"][data-row-title=""] [aria-colindex="1"]').first().click();
    await page.keyboard.press('Shift+Enter');
    await expect(page.getByRole('dialog', { name: /행 페이지/ })).toContainText('한유나');
  });
});

test.describe('DB-07 화면 (브라우저 2개)', () => {
  test('DB-07 다른 사람이 편집 중인 셀에 그 사람 색 테두리·이름표, 확정한 값은 1초 안에 내 화면에', async ({
    page,
    browser,
  }) => {
    const d = await seedDb(['공동셀'], [{ name: '메모', type: 'text' }]);
    const ctxB = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    const pb = await ctxB.newPage();
    try {
      await loginUi(page, 'lim.junho', `p/${d.id}`);
      await loginUi(pb, 'han.yuna', `p/${d.id}`);
      await expect(cell(pb, '공동셀', 2)).toBeVisible();
      await cell(page, '공동셀', 2).click();
      await page.keyboard.press('Enter');
      await page.keyboard.type('임준호 입력');
      await expect(cell(pb, '공동셀', 2).getByText('임준호님이 편집 중')).toBeAttached({
        timeout: 5_000,
      });
      await expect(cell(pb, '공동셀', 2).getByText('임준호', { exact: true })).toBeVisible();
      const outline = await cell(pb, '공동셀', 2).evaluate(
        (e) => getComputedStyle(e).outlineStyle + ' ' + getComputedStyle(e).outlineWidth,
      );
      expect(outline).toBe('solid 2px');
      await page.keyboard.press('Enter');
      const t0 = Date.now();
      await expect(cell(pb, '공동셀', 2)).toContainText('임준호 입력', { timeout: 2_000 });
      const dt = Date.now() - t0;
      console.log(`[DB-07] 셀 반영 ${dt}ms`);
      expect(dt).toBeLessThan(1_000);
      await expect(cell(pb, '공동셀', 2).getByText('임준호님이 편집 중')).toHaveCount(0, {
        timeout: 5_000,
      });
    } finally {
      await ctxB.close();
    }
  });
});

test.describe('DB-08 화면', () => {
  test('DB-08 CSV 내보내기(이 보기) 다운로드는 UTF-8 BOM', async ({ page }) => {
    const d = await seedDb(['내보낼행']);
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await page.getByRole('button', { name: '데이터베이스 메뉴' }).click();
    const dl = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'CSV 내보내기 (이 보기)' }).click();
    const file = await (await dl).path();
    const buf = (await import('node:fs')).readFileSync(file);
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(buf.toString('utf8')).toContain('내보낼행');
  });

  test('DB-08 CSV 행 추가(열 매핑) 화면, 1만 행 넘으면 백그라운드 + 진행률 막대', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const d = await seedDb([], [{ name: '번호', type: 'number' }]);
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await page.getByRole('button', { name: '데이터베이스 메뉴' }).click();
    await page.getByRole('menuitem', { name: 'CSV 가져오기 (행 추가)' }).click();
    const dlg = page.getByRole('dialog', { name: /CSV 행 추가/ });
    const csv = `제목,숫자\n${Array.from({ length: 12_000 }, (_, i) => `큰행${i},${i}`).join('\n')}\n`;
    await dlg
      .getByLabel('CSV 파일')
      .setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(dlg.getByText('1만 행이 넘어 백그라운드 작업으로 가져옵니다')).toBeVisible({
      timeout: 20_000,
    });
    await dlg.getByLabel('제목 열을 넣을 속성').selectOption({ label: '이름 · 제목' });
    await dlg.getByLabel('숫자 열을 넣을 속성').selectOption({ label: '번호 · 숫자' });
    await dlg.getByRole('button', { name: '가져오기' }).click();
    const bar = dlg.getByRole('progressbar', { name: '가져오기 진행률' });
    await expect(bar).toBeVisible();
    await until(
      async () =>
        Number((await bar.getAttribute('aria-valuenow').catch(() => null)) ?? 0) > 0 ||
        !(await bar.isVisible().catch(() => false)),
      120_000,
      'progress',
    );
    await until(
      async () => (await owner.call('GET', `/databases/${d.id}`)).body.rowCount === 12_000,
      150_000,
      'rows',
    );
    await expect(
      page.getByText('행 12,000개를 추가했습니다').or(page.getByText('행 12000개를 추가했습니다')),
    ).toBeVisible({ timeout: 20_000 });
  });
});

test.describe('DB-02 · DB-03 · DB-04 화면 보강', () => {
  test('DB-02 숫자 형식(원화·퍼센트·소수)·상태·날짜 표시, 타입 변경 사전 안내에 비울 행 수', async ({
    page,
  }) => {
    const d = await seedDb(
      ['가', '나', '다'],
      [
        { name: '금액', type: 'number', config: { format: 'krw' } },
        { name: '비율', type: 'number', config: { format: 'percent' } },
        { name: '소수', type: 'number', config: { format: 'decimal' } },
        { name: '상태', type: 'status' },
        { name: '날짜', type: 'date' },
        { name: '바꿀값', type: 'text' },
      ],
    );
    const st = d.P['상태'];
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['가']}/values`, {
      values: {
        [d.P['금액'].id]: 12000,
        [d.P['비율'].id]: 0.5,
        [d.P['소수'].id]: 2.75,
        [st.id]: st.config.options[1].id,
        [d.P['날짜'].id]: { start: '2026-12-10' },
        [d.P['바꿀값'].id]: '12',
      },
    });
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['나']}/values`, {
      values: { [d.P['바꿀값'].id]: '숫자아님' },
    });
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['다']}/values`, {
      values: { [d.P['바꿀값'].id]: '7' },
    });
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    const row = page.locator('[role="row"][data-row-title="가"]');
    await expect(row.locator('[data-prop="금액"]')).toHaveText(/₩\s?12,000/);
    await expect(row.locator('[data-prop="비율"]')).toHaveText(/0\.5\s?%/);
    await expect(row.locator('[data-prop="소수"]')).toHaveText(/2\.75/);
    await expect(row.locator('[data-prop="상태"]')).toHaveText(/진행 중/);
    await expect(row.locator('[data-prop="날짜"]')).toHaveText(/2026\. 12\. 10\./);
    // 타입 변경 안내
    await page
      .getByRole('columnheader')
      .filter({ hasText: '바꿀값' })
      .getByRole('button', { name: '바꿀값' })
      .click();
    const pm = page.getByRole('dialog', { name: '속성 메뉴: 바꿀값' });
    await pm.getByLabel('속성 타입').selectOption({ label: '숫자' });
    const cd = page.getByRole('dialog', { name: '‘바꿀값’ 타입 바꾸기' });
    await expect(cd).toBeVisible();
    await expect(cd).toContainText('3개 행 가운데 1개 행의 값이 비워집니다');
  });

  test('DB-03 첫 열(제목) 고정: 가로 스크롤해도 제목 셀은 제자리', async ({ page }) => {
    const props = Array.from({ length: 8 }, (_, i) => ({ name: `넓은열${i}`, type: 'text' }));
    const d = await seedDb(['고정행'], props);
    await page.setViewportSize({ width: 1100, height: 700 });
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    const titleCell = cell(page, '고정행', 1);
    const x0 = (await titleCell.boundingBox())!.x;
    await page.locator('[role="grid"]').evaluate((g) => (g.parentElement!.scrollLeft = 600));
    await expect
      .poll(() => page.locator('[role="grid"]').evaluate((g) => g.parentElement!.scrollLeft))
      .toBeGreaterThan(300);
    expect(Math.abs((await titleCell.boundingBox())!.x - x0)).toBeLessThan(2);
    expect(Math.abs((await cell(page, '고정행', 3).boundingBox())!.x - x0)).toBeGreaterThan(50);
  });

  test('DB-04 카드에 제목 + 고른 속성(카드에 보일 속성) 표시', async ({ page }) => {
    const d = await seedDb(
      ['카드A'],
      [
        {
          name: '단계',
          type: 'select',
          config: { options: [{ id: 's', name: '시작', color: 'gray' }] },
        },
        { name: '담당자', type: 'person' },
        { name: '메모', type: 'text' },
      ],
    );
    await owner.call('PATCH', `/databases/${d.id}/rows/${d.R['카드A']}/values`, {
      values: {
        [d.P['단계'].id]: 's',
        [d.P['담당자'].id]: [uid('han.yuna')],
        [d.P['메모'].id]: '숨길메모',
      },
    });
    await owner.call('POST', `/databases/${d.id}/views`, {
      name: '보드',
      type: 'board',
      config: { boardGroupProp: d.P['단계'].id, cardProps: [d.P['담당자'].id] },
    });
    await loginUi(page, 'lim.junho', `p/${d.id}`);
    await page.getByRole('tab', { name: '보드' }).click();
    const card = page.getByRole('button', { name: /^카드A, 시작 열/ });
    await expect(card).toContainText('카드A');
    await expect(card).toContainText('한유나');
    await expect(card).not.toContainText('숨길메모');
  });
});
