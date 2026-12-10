import type { Locator, Page } from '@playwright/test';
import {
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { body, stored, textOf } from '../support/editor';
import { expect, psql, test } from '../support/fixtures';
import { openDoc, until } from '../support/realtime';
import { appendBlocks, cdoc, type Block } from '../support/ydoc';

// QA 4차 — 03에서 아직 미확인인 줄 중 API 테스트만 있던 화면 쪽 조건을 브라우저로 확인한다
// NOTI-01 99+, PERM-03 공유 대화상자 자물쇠, CMT-01 블록 메뉴 댓글, CMT-02 페이지 댓글, CMT-03 실시간·해결,
// LINK-04 백링크 목록 화면, VER-04 휴지통 링크 배너
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 서지후 — 팀스페이스 소유자
let mem: Session; // 윤서연 — 멤버(편집)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('seo.jihoo');
  mem = await loginApi('yoon.seoyeon');
  ts = await createTeamspace(owner, {
    name: `QA4 UI ${uniq()}`,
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

async function pageWith(title: string, blocks: Block[]) {
  const p = await createPage(owner, { teamspaceId: ts.id }, title);
  const d = await openDoc(owner, p.id);
  appendBlocks(d.doc, blocks);
  await until(async () => textOf(await stored(owner, p.id)).length > 0, 10_000, 'saved');
  d.destroy();
  return p;
}
const panelCard = (page: Page, text: string): Locator =>
  // 페이지 댓글은 제목 아래 "페이지 댓글" 영역과 우측 댓글 패널 양쪽에 보인다 → 패널 쪽 카드
  page
    .getByRole('complementary', { name: '댓글' })
    .locator('article[data-thread-id]')
    .filter({ hasText: text });
async function openComments(page: Page) {
  const btn = page.getByRole('banner', { name: '상단 바' }).getByRole('button', { name: '댓글' });
  if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
  await expect(page.getByRole('button', { name: '페이지에 댓글 달기' })).toBeVisible();
}

test.describe('NOTI-01 · PERM-03', () => {
  test('NOTI-01 사이드바 알림함 안 읽은 개수는 100개부터 "99+", 새 알림은 새로 고치지 않아도 붙는다', async ({
    page,
  }) => {
    const me = await loginApi('manager');
    const sharer = await loginApi('admin');
    await me.call('POST', '/notifications/read', { all: true });
    const mts = await createTeamspace(me, { name: `QA4 99 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(me, { teamspaceId: mts.id }, `99 ${uniq()}`);
    const ws = psql(
      `SELECT workspace_id FROM users u JOIN workspace_members m ON m.user_id=u.id WHERE u.email='${email('manager')}' LIMIT 1`,
    );
    // 안 읽은 알림 99개를 e2e DB에 직접 만든다(본인 팀스페이스 페이지 대상, 실시간 이벤트 없음)
    psql(
      `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, group_key)
       SELECT gen_random_uuid(), '${ws}', '${uid('manager')}', 'mention', '${p.id}', 'qa4-99:' || g
         FROM generate_series(1, 99) g`,
    );
    try {
      await loginUi(page, 'manager');
      const inbox = page
        .getByRole('navigation', { name: '사이드바' })
        .getByRole('button', { name: /알림함/ });
      await expect(inbox).toHaveAccessibleName(/안 읽은 알림 99개/);
      await expect(inbox).toContainText('99');
      await expect(inbox).not.toContainText('99+');
      // 다른 사람이 공유 → 100개, 실시간으로 "99+"
      const sts = await createTeamspace(sharer, {
        name: `QA4 99공유 ${uniq()}`,
        visibility: 'closed',
      });
      const sp = await createPage(sharer, { teamspaceId: sts.id }, `공유 ${uniq()}`);
      const g = await sharer.call('POST', `/pages/${sp.id}/grants`, {
        subjectType: 'user',
        subjectId: uid('manager'),
        role: 'view',
      });
      expect(g.status, JSON.stringify(g.body)).toBe(200);
      await expect(inbox).toHaveAccessibleName(/안 읽은 알림 100개/, { timeout: 5_000 });
      await expect(inbox).toContainText('99+');
    } finally {
      await me.call('POST', '/notifications/read', { all: true });
      await me.dispose();
      await sharer.dispose();
    }
  });

  test('PERM-03 공유 대화상자: 상속 끊긴 페이지는 상단 공유 버튼에 자물쇠("제한된 페이지"), 대화상자에 "이 페이지는 제한됨"', async ({
    page,
  }) => {
    const top = await createPage(owner, { teamspaceId: ts.id }, `상위 ${uniq()}`);
    const child = await createPage(owner, { parentId: top.id }, `제한 ${uniq()}`);
    expect((await owner.call('PUT', `/pages/${child.id}/inherit`, { inherit: false })).status).toBe(
      200,
    );
    await loginUi(page, 'seo.jihoo', `p/${child.id}`);
    const share = page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: /공유/ });
    await expect(share).toHaveAccessibleName(/제한된 페이지/);
    await share.click();
    const dlg = page.getByRole('dialog', { name: /공유/ });
    await expect(dlg).toContainText('이 페이지는 제한됨');
    // 상속 중인 상위 페이지는 표시하지 않는다
    await page.keyboard.press('Escape');
    await page.goto(page.url().replace(child.id, top.id));
    await expect(
      page.getByRole('banner', { name: '상단 바' }).getByRole('button', { name: /공유/ }),
    ).not.toHaveAccessibleName(/제한된 페이지/);
  });
});

test.describe('CMT-01 · CMT-02 · CMT-03 화면', () => {
  test('CMT-01 블록 메뉴 "댓글"로 블록 전체에 댓글(kind=block, 그 블록 ID)', async ({ page }) => {
    const p = await pageWith(`블록메뉴댓글 ${uniq()}`, [
      { type: 'paragraph', parts: ['댓글 달 블록'] },
    ]);
    await loginUi(page, 'yoon.seoyeon', `p/${p.id}`);
    const target = body(page).locator('p').filter({ hasText: '댓글 달 블록' });
    await target.click();
    await target.hover();
    await page.getByRole('button', { name: '끌어서 옮기기 · 클릭해 메뉴 열기' }).click();
    const menu = page.getByRole('dialog', { name: '블록 메뉴' });
    await menu.getByRole('option', { name: /^댓글/ }).click();
    const box = page.getByRole('textbox', { name: '새 댓글' });
    await expect(box).toBeFocused();
    await page.keyboard.type('블록 전체 의견');
    await page.keyboard.press('Enter');
    await expect
      .poll(
        async () => ((await mem.call('GET', `/pages/${p.id}/comments`)).body.items as any[]).length,
      )
      .toBe(1);
    const th = (await mem.call('GET', `/pages/${p.id}/comments`)).body.items[0];
    expect(th.kind).toBe('block');
    const blockId = (await stored(owner, p.id)).content!.find((n) =>
      JSON.stringify(n).includes('댓글 달 블록'),
    )!.attrs.blockId;
    expect(th.anchor.blockId).toBe(blockId);
    await expect(panelCard(page, '블록 전체 의견')).toBeVisible();
  });

  test('CMT-02 · CMT-03 페이지 댓글 스레드(화면에서 작성), 다른 사람의 새 댓글·답글이 열린 화면에 실시간, 해결 → "해결된 댓글" 목록 → 다시 열기', async ({
    page,
  }) => {
    const p = await pageWith(`페이지댓글 ${uniq()}`, [
      { type: 'paragraph', parts: ['앞 원문구절 뒤'] },
    ]);
    await loginUi(page, 'yoon.seoyeon', `p/${p.id}`);
    await openComments(page);
    await page.getByRole('button', { name: '페이지에 댓글 달기' }).click();
    await expect(page.getByRole('textbox', { name: '새 댓글' })).toBeFocused();
    await page.keyboard.type('화면에서 쓴 페이지 댓글');
    await page.keyboard.press('Enter');
    await expect(panelCard(page, '화면에서 쓴 페이지 댓글')).toBeVisible();
    await expect(page.getByRole('region', { name: '페이지 댓글' })).toContainText(
      '화면에서 쓴 페이지 댓글',
    );
    const mine = ((await mem.call('GET', `/pages/${p.id}/comments`)).body.items as any[]).find(
      (t) => JSON.stringify(t).includes('화면에서 쓴'),
    );
    expect(mine.kind).toBe('page');
    // 실시간: 다른 사람(서지후)의 새 댓글·답글
    let t0 = Date.now();
    const c = await owner.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('소유자 새 댓글'),
    });
    expect(c.status).toBe(201);
    await expect(panelCard(page, '소유자 새 댓글')).toBeVisible({ timeout: 5_000 });
    const tNew = Date.now() - t0;
    t0 = Date.now();
    await owner.call('POST', `/pages/${p.id}/comments`, {
      threadId: mine.id,
      body: cdoc('소유자 답글'),
    });
    await expect(panelCard(page, '화면에서 쓴 페이지 댓글')).toContainText('소유자 답글', {
      timeout: 5_000,
    });
    test.info().annotations.push({
      type: 'metric',
      description: `새 댓글 ${tNew}ms · 답글 ${Date.now() - t0}ms`,
    });
    // 해결
    const card = panelCard(page, '소유자 새 댓글');
    await card.getByRole('button', { name: '해결' }).click();
    await expect(page.getByText('댓글을 해결했습니다')).toBeVisible();
    await expect(panelCard(page, '소유자 새 댓글')).toHaveCount(0);
    await page
      .getByRole('switch', { name: '해결된 댓글 보기' })
      .or(page.getByLabel('해결된 댓글 보기'))
      .first()
      .click();
    const resolved = panelCard(page, '소유자 새 댓글');
    await expect(resolved).toBeVisible();
    await expect(resolved).toContainText('해결됨');
    await resolved.getByRole('button', { name: '다시 열기' }).click();
    await expect(page.getByText('댓글을 다시 열었습니다')).toBeVisible();
    await expect
      .poll(
        async () =>
          ((await owner.call('GET', `/pages/${p.id}/comments`)).body.items as any[]).find(
            (t) => t.id === c.body.thread.id,
          )?.resolvedAt ?? null,
      )
      .toBeNull();
  });

  test('CMT-03 인라인 댓글을 해결하면 본문 강조가 사라지고, 다시 열면 돌아온다', async ({
    page,
  }) => {
    const p = await pageWith(`인라인해결 ${uniq()}`, [
      { type: 'paragraph', parts: ['앞부분 강조대상 뒷부분'] },
    ]);
    await loginUi(page, 'yoon.seoyeon', `p/${p.id}`);
    await body(page).getByText('앞부분 강조대상 뒷부분').click();
    await page.keyboard.press('End');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+m');
    await expect(page.getByRole('textbox', { name: '새 댓글' })).toBeFocused();
    await page.keyboard.type('인라인 해결용');
    await page.keyboard.press('Enter');
    const mark = body(page)
      .locator('[data-comment-thread], .libro-comment, mark')
      .filter({ hasText: '강조대상' });
    await expect(mark.first()).toBeVisible();
    await openComments(page);
    await panelCard(page, '인라인 해결용').getByRole('button', { name: '해결' }).click();
    await expect(page.getByText('댓글을 해결했습니다')).toBeVisible();
    await expect(mark).toHaveCount(0);
    await page
      .getByRole('switch', { name: '해결된 댓글 보기' })
      .or(page.getByLabel('해결된 댓글 보기'))
      .first()
      .click();
    await panelCard(page, '인라인 해결용').getByRole('button', { name: '다시 열기' }).click();
    await expect(mark.first()).toBeVisible();
  });
});

test.describe('LINK-04 · VER-04 화면', () => {
  test('LINK-04 페이지 하단 "이 페이지를 언급한 곳 N": 언급한 페이지 제목(링크)·경로·구절, 누르면 그 페이지', async ({
    page,
  }) => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `백링크화면 ${uniq()}`);
    const parent = await createPage(owner, { teamspaceId: ts.id }, `언급부모 ${uniq()}`);
    const a = await createPage(owner, { parentId: parent.id }, `언급한쪽 ${uniq()}`);
    const d = await openDoc(owner, a.id);
    appendBlocks(d.doc, [
      {
        type: 'paragraph',
        parts: ['참고 구절 ', { mention: { kind: 'page', id: target.id } }, ' 끝'],
      },
    ]);
    await until(
      async () => (await owner.call('GET', `/pages/${target.id}/backlinks`)).body.total === 1,
      15_000,
      'backlink',
    );
    d.destroy();
    await loginUi(page, 'yoon.seoyeon', `p/${target.id}`);
    const toggle = page.getByRole('button', { name: '이 페이지를 언급한 곳 1' });
    await expect(toggle).toBeVisible();
    await toggle.click();
    const sec = page
      .getByRole('region', { name: /이 페이지를 언급한 곳/ })
      .or(page.locator('section[aria-labelledby="backlinks-title"]'))
      .first();
    await expect(sec.getByRole('link', { name: a.title })).toBeVisible();
    await expect(sec).toContainText(parent.title);
    await expect(sec).toContainText('참고 구절');
    await sec.getByRole('link', { name: a.title }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${a.id}$`));
  });

  test('VER-04 휴지통 페이지 링크(전체 권한자): "휴지통에 있는 페이지 · 복원 · 영구 삭제" 배너와 읽기 전용 본문', async ({
    page,
  }) => {
    const p = await pageWith(`휴지통배너 ${uniq()}`, [
      { type: 'paragraph', parts: ['지운 페이지 본문'] },
    ]);
    expect((await owner.call('DELETE', `/pages/${p.id}`)).status).toBeLessThan(300);
    await loginUi(page, 'seo.jihoo', `p/${p.id}`);
    await expect(page.getByText(/휴지통에 있는 페이지입니다/)).toBeVisible();
    await expect(page.getByRole('button', { name: '복원' })).toBeVisible();
    await expect(page.getByRole('button', { name: '영구 삭제' })).toBeVisible();
    // 읽기 전용 본문은 이름이 "… 본문 (읽기 전용)"
    const ro = page.getByRole('textbox', { name: /본문 \(읽기 전용\)$/ });
    await expect(ro).toContainText('지운 페이지 본문');
    await expect(ro).toHaveAttribute('contenteditable', 'false');
  });
});
