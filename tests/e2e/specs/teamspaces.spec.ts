import type { Page } from '@playwright/test';
import {
  BASE_URL,
  bootstrap,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { expect, psql, test } from '../support/fixtures';
import { openDoc, until } from '../support/realtime';

// WS-01 · WS-02 · WS-03

const uid = (handle: string) => psql(`SELECT id FROM users WHERE email='${email(handle)}'`);
const groupId = (name: string) => psql(`SELECT id FROM groups WHERE name='${name}'`);
const sidebarTree = (page: Page) =>
  page.getByRole('navigation', { name: '사이드바' }).getByRole('tree', { name: '팀스페이스' });

let owner: Session; // 강동욱(영업 멤버, 일반 멤버)
let other: Session; // 박민수(생산관리)
test.beforeAll(async () => {
  owner = await loginApi('kang.dongwook');
  other = await loginApi('park.minsu');
});
test.afterAll(async () => {
  await owner?.dispose();
  await other?.dispose();
});

test.describe('WS-01 워크스페이스', () => {
  test('WS-01 시드 워크스페이스는 세아상역 1개이고 화면에 전환 UI가 없다', async ({ page }) => {
    expect(psql('SELECT count(*) FROM workspaces')).toBe('1');
    const b = await bootstrap(owner);
    expect(b.workspace.name).toBe('세아상역');
    await loginUi(page, 'kang.dongwook');
    await page.getByRole('button', { name: '워크스페이스 메뉴' }).click();
    const menu = page.getByRole('menu', { name: '워크스페이스 메뉴' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['설정', '내 작업', '로그아웃']); // '내 작업'(IO-06) 추가
    await expect(menu.getByText(/워크스페이스 (전환|추가)|switch workspace/i)).toHaveCount(0);
  });
});

test.describe('WS-02 팀스페이스 생성 · 설정', () => {
  test('WS-02 멤버가 사이드바에서 팀스페이스를 만들면 소유자가 되고 기본 권한은 멤버 편집 · 비멤버 보기', async ({
    page,
  }) => {
    const name = `QA팀 ${uniq()}`;
    await loginUi(page, 'kang.dongwook');
    await page.getByRole('button', { name: '팀스페이스 만들기' }).click();
    const dlg = page.getByRole('dialog', { name: '새 팀스페이스' });
    await dlg.getByLabel('이름').fill(name);
    await dlg.getByLabel('설명').fill('QA 설명');
    await dlg.getByRole('button', { name: '팀스페이스 만들기' }).click();
    await expect(page.getByText(`'${name}' 팀스페이스를 만들었습니다.`)).toBeVisible();
    await expect(sidebarTree(page).getByRole('treeitem', { name, exact: true })).toBeVisible();
    const ts = (await owner.call('GET', '/teamspaces')).body.items.find(
      (x: any) => x.name === name,
    );
    expect(ts).toMatchObject({
      myRole: 'owner',
      visibility: 'open',
      memberRole: 'edit',
      nonmemberRole: 'view',
      description: 'QA 설명',
    });
  });

  test('WS-02 이름 1~50자, 워크스페이스 안에서 고유, 아이콘·설명·공개/비공개 지정', async () => {
    const base = uniq('N');
    expect((await owner.call('POST', '/teamspaces', { name: '' })).status).toBe(400);
    expect((await owner.call('POST', '/teamspaces', { name: 'x'.repeat(51) })).status).toBe(400);
    const fifty = `${base}${'가'.repeat(50 - base.length)}`;
    const ok = await owner.call('POST', '/teamspaces', {
      name: fifty,
      icon: '🧪',
      description: '설명',
      visibility: 'closed',
    });
    expect(ok.status).toBeLessThan(300);
    expect(ok.body.teamspace).toMatchObject({
      name: fifty,
      icon: '🧪',
      description: '설명',
      visibility: 'closed',
    });
    const dup = await other.call('POST', '/teamspaces', { name: fifty });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('TEAMSPACE_NAME_TAKEN');
  });

  test('WS-02 공개 팀스페이스는 비멤버가 페이지를 보고 직접 참여, 비공개는 비멤버에게 존재를 숨긴다', async () => {
    const open = await createTeamspace(owner, { name: `공개 ${uniq()}`, visibility: 'open' });
    const closed = await createTeamspace(owner, { name: `비공개 ${uniq()}`, visibility: 'closed' });
    const po = await createPage(owner, { teamspaceId: open.id }, '공개 페이지');
    const pc = await createPage(owner, { teamspaceId: closed.id }, '비공개 페이지');
    // 공개: 목록·상세·트리·페이지 보기(보기 권한), 참여
    const list = (await other.call('GET', '/teamspaces')).body.items.map((x: any) => x.id);
    expect(list).toContain(open.id);
    expect(list).not.toContain(closed.id);
    expect((await other.call('GET', `/pages/${po.id}`)).body.myRole).toBe('view');
    expect((await other.call('GET', `/teamspaces/${open.id}/tree`)).status).toBe(200);
    expect((await other.call('POST', `/teamspaces/${open.id}/join`)).status).toBeLessThan(300);
    expect((await other.call('GET', `/pages/${po.id}`)).body.myRole).toBe('edit');
    // 비공개: 모든 경로 404 (존재를 숨김)
    for (const [m, p] of [
      ['GET', `/teamspaces/${closed.id}`],
      ['GET', `/teamspaces/${closed.id}/tree`],
      ['GET', `/teamspaces/${closed.id}/members`],
      ['POST', `/teamspaces/${closed.id}/join`],
      ['GET', `/pages/${pc.id}`],
    ] as const) {
      const r = await other.call(m, p, m === 'POST' ? {} : undefined);
      expect(r.status, `${m} ${p}`).toBe(404);
    }
    // 없는 id와 같은 응답
    const ghost = await other.call('GET', `/teamspaces/00000000-0000-7000-8000-000000000000`);
    const hidden = await other.call('GET', `/teamspaces/${closed.id}`);
    expect(hidden.body).toEqual(ghost.body);
  });

  test('WS-02 팀스페이스 기본 권한(멤버)·비멤버 기본 권한(공개일 때만)을 정한다', async () => {
    const ts = await createTeamspace(owner, {
      name: `권한 ${uniq()}`,
      visibility: 'open',
      memberRole: 'comment',
      nonmemberRole: 'none',
    });
    const p = await createPage(owner, { teamspaceId: ts.id }, '권한 페이지');
    expect((await other.call('GET', `/pages/${p.id}`)).status).toBe(404); // 비멤버 none
    expect(
      (await owner.call('PATCH', `/teamspaces/${ts.id}`, { nonmemberRole: 'view' })).status,
    ).toBe(200);
    expect((await other.call('GET', `/pages/${p.id}`)).body.myRole).toBe('view');
    await other.call('POST', `/teamspaces/${ts.id}/join`);
    expect((await other.call('GET', `/pages/${p.id}`)).body.myRole).toBe('comment');
    expect((await owner.call('PATCH', `/teamspaces/${ts.id}`, { memberRole: 'edit' })).status).toBe(
      200,
    );
    expect((await other.call('GET', `/pages/${p.id}`)).body.myRole).toBe('edit');
    // 비공개로 바꾸면 비멤버 권한은 적용되지 않는다
    const c = await createTeamspace(owner, {
      name: `비공개권한 ${uniq()}`,
      visibility: 'closed',
      nonmemberRole: 'view',
    });
    const pc = await createPage(owner, { teamspaceId: c.id }, 'x');
    expect((await other.call('GET', `/pages/${pc.id}`)).status).toBe(404);
  });

  test('WS-02 보관하면 사이드바에서 사라지고 읽기 전용, 관리자·소유자가 해제한다', async ({
    page,
  }) => {
    const ts = await createTeamspace(owner, { name: `보관 ${uniq()}`, visibility: 'open' });
    const p = await createPage(owner, { teamspaceId: ts.id }, '보관 페이지');
    await other.call('POST', `/teamspaces/${ts.id}/join`);
    await loginUi(page, 'park.minsu');
    await expect(
      sidebarTree(page).getByRole('treeitem', { name: ts.name, exact: true }),
    ).toBeVisible();
    // 일반 멤버는 보관 못 함
    expect(
      (await other.call('POST', `/teamspaces/${ts.id}/archive`)).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await owner.call('POST', `/teamspaces/${ts.id}/archive`)).status).toBeLessThan(300);
    await expect(
      sidebarTree(page).getByRole('treeitem', { name: ts.name, exact: true }),
    ).toHaveCount(0, { timeout: 3_000 });
    await page.reload();
    await expect(
      sidebarTree(page).getByRole('treeitem', { name: ts.name, exact: true }),
    ).toHaveCount(0);
    expect((await other.call('GET', '/teamspaces')).body.items.map((x: any) => x.id)).not.toContain(
      ts.id,
    );
    const pg = (await other.call('GET', `/pages/${p.id}`)).body;
    expect(pg.readOnlyReason).toBe('archived');
    expect(pg.myRole).toBe('view');
    expect(
      (await owner.call('POST', '/pages', { teamspaceId: ts.id, title: 'x' })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await owner.call('PATCH', `/pages/${p.id}`, { icon: { type: 'emoji', value: '🔥' } }))
        .status,
    ).toBeGreaterThanOrEqual(400);
    const ticket = (await owner.call('POST', '/collab/tickets', { pageId: p.id })).body;
    expect(ticket.readOnly).toBe(true);
    // 화면: 보관 안내
    await page.goto(`${BASE_URL}p/${p.id}`);
    await expect(page.getByText('보관된 팀스페이스의 페이지라 편집할 수 없습니다.')).toBeVisible();
    // 해제: 일반 멤버 불가, 관리자 가능
    expect(
      (await other.call('POST', `/teamspaces/${ts.id}/unarchive`)).status,
    ).toBeGreaterThanOrEqual(400);
    const admin = await loginApi('manager');
    expect((await admin.call('POST', `/teamspaces/${ts.id}/unarchive`)).status).toBeLessThan(300);
    expect((await other.call('GET', `/pages/${p.id}`)).body.readOnlyReason).toBeNull();
    // 소유자도 해제 가능
    expect((await owner.call('POST', `/teamspaces/${ts.id}/archive`)).status).toBeLessThan(300);
    expect((await owner.call('POST', `/teamspaces/${ts.id}/unarchive`)).status).toBeLessThan(300);
    await admin.dispose();
  });
});

test.describe('WS-03 팀스페이스 멤버', () => {
  test('WS-03 소유자가 멤버·그룹 추가·제거, 소유자 지정. 마지막 소유자는 제거·강등 불가. 멤버는 관리 불가', async () => {
    const ts = await createTeamspace(owner, { name: `멤버 ${uniq()}`, visibility: 'closed' });
    const me = uid('kang.dongwook');
    const park = uid('park.minsu');
    const it = groupId('IT');
    const add = await owner.call('POST', `/teamspaces/${ts.id}/members`, {
      members: [
        { subjectType: 'user', subjectId: park },
        { subjectType: 'group', subjectId: it },
      ],
    });
    expect(add.status).toBeLessThan(300);
    const ids = add.body.items.map((m: any) => m.subjectId);
    expect(ids).toEqual(expect.arrayContaining([me, park, it]));
    // 그룹 멤버(IT 한유나)는 비공개 팀스페이스를 본다
    const yuna = await loginApi('han.yuna');
    expect((await yuna.call('GET', `/teamspaces/${ts.id}`)).status).toBe(200);
    // 멤버(박민수)는 멤버 관리 불가
    const r = await other.call('POST', `/teamspaces/${ts.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('seo.jihoo') }],
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    // 마지막 소유자 보호
    const demote = await owner.call('PATCH', `/teamspaces/${ts.id}/members/${me}`, {
      role: 'member',
    });
    expect(demote.body.error?.code).toBe('TEAMSPACE_LAST_OWNER');
    const rm = await owner.call('DELETE', `/teamspaces/${ts.id}/members/${me}`);
    expect(rm.body.error?.code).toBe('TEAMSPACE_LAST_OWNER');
    const leave = await owner.call('POST', `/teamspaces/${ts.id}/leave`);
    expect(leave.body.error?.code).toBe('TEAMSPACE_LAST_OWNER');
    // 소유자 지정 후에는 강등 가능
    expect(
      (await owner.call('PATCH', `/teamspaces/${ts.id}/members/${park}`, { role: 'owner' })).status,
    ).toBeLessThan(300);
    expect(
      (await owner.call('PATCH', `/teamspaces/${ts.id}/members/${me}`, { role: 'member' })).status,
    ).toBeLessThan(300);
    // 그룹·사용자 제거
    expect((await other.call('DELETE', `/teamspaces/${ts.id}/members/${it}`)).status).toBeLessThan(
      300,
    );
    expect((await yuna.call('GET', `/teamspaces/${ts.id}`)).status).toBe(404);
    await yuna.dispose();
  });

  test('WS-03 공개 팀스페이스는 둘러보기에서 직접 참여하고 나간다(UI)', async ({ page }) => {
    const ts = await createTeamspace(owner, { name: `참여 ${uniq()}`, visibility: 'open' });
    await loginUi(page, 'park.minsu');
    await page.getByRole('button', { name: '팀스페이스 둘러보기' }).click();
    const dlg = page.getByRole('dialog', { name: '팀스페이스 둘러보기' });
    const row = dlg.getByRole('listitem').filter({ hasText: ts.name });
    await row.getByRole('button', { name: '참여' }).click();
    await expect(page.getByText(`'${ts.name}'에 참여했습니다.`)).toBeVisible();
    expect((await other.call('GET', `/teamspaces/${ts.id}`)).body.myRole).toBe('member');
    await page.keyboard.press('Escape');
    const item = sidebarTree(page).getByRole('treeitem', { name: ts.name, exact: true });
    await item.getByRole('button', { name: `팀스페이스 메뉴: ${ts.name}` }).click();
    await page.getByRole('menuitem', { name: '팀스페이스 나가기' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '팀스페이스 나가기' }).click();
    await expect
      .poll(async () => (await other.call('GET', `/teamspaces/${ts.id}`)).body.myRole)
      .toBeNull();
    // 비공개는 직접 참여 불가
    const closed = await createTeamspace(owner, { name: `닫힘 ${uniq()}`, visibility: 'closed' });
    expect((await other.call('POST', `/teamspaces/${closed.id}/join`)).status).toBe(404);
  });

  test('WS-03 멤버에서 빠지면 열려 있는 편집 세션이 5초 안에 권한에 맞게 바뀐다(공개 → 읽기 전용, 비공개 → 끊김)', async () => {
    const park = uid('park.minsu');
    const open = await createTeamspace(owner, { name: `세션공개 ${uniq()}`, visibility: 'open' });
    const closed = await createTeamspace(owner, {
      name: `세션비공개 ${uniq()}`,
      visibility: 'closed',
    });
    for (const t of [open, closed])
      await owner.call('POST', `/teamspaces/${t.id}/members`, {
        members: [{ subjectType: 'user', subjectId: park }],
      });
    const po = await createPage(owner, { teamspaceId: open.id }, '열린 문서');
    const pc = await createPage(owner, { teamspaceId: closed.id }, '닫힌 문서');
    const d1 = await openDoc(other, po.id);
    const d2 = await openDoc(other, pc.id);
    expect(d1.readOnly).toBe(false);
    const t0 = Date.now();
    await owner.call('DELETE', `/teamspaces/${open.id}/members/${park}`);
    await owner.call('DELETE', `/teamspaces/${closed.id}/members/${park}`);
    await until(
      () => d1.stateless.some((m) => m.type === 'perm' && m.readOnly === true),
      5_000,
      'open → readOnly',
    );
    await until(() => d2.closed !== null || d2.authFailed !== null, 5_000, 'closed → disconnect');
    test.info().annotations.push({ type: 'metric', description: `권한 반영 ${Date.now() - t0}ms` });
    d1.destroy();
    d2.destroy();
  });

  test('WS-03 사이드바 팀스페이스 순서 변경·숨김은 사용자별로 저장되고, 새로 고친 뒤에도 숨긴 것을 다시 보일 수 있다', async ({
    page,
    browser,
  }) => {
    const s = await loginApi('jung.hyejin');
    await s.call('PUT', '/me/sidebar', { teamspaceOrder: [], hiddenTeamspaces: [] });
    try {
      await loginUi(page, 'jung.hyejin');
      const tree = sidebarTree(page);
      const names = async () =>
        tree
          .locator(':scope > [role=treeitem]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      await expect(tree.getByRole('treeitem').first()).toBeVisible();
      const before = await names();
      expect(before.length).toBeGreaterThanOrEqual(3);
      const [first, second] = [before[0]!, before[1]!];
      await tree
        .getByRole('treeitem', { name: first, exact: true })
        .getByRole('button', { name: `팀스페이스 메뉴: ${first}` })
        .click();
      await page.getByRole('menuitem', { name: '아래로 옮기기' }).click();
      await expect.poll(names).toEqual([second, first, ...before.slice(2)]);
      await tree
        .getByRole('treeitem', { name: second, exact: true })
        .getByRole('button', { name: `팀스페이스 메뉴: ${second}` })
        .click();
      await page.getByRole('menuitem', { name: '사이드바에서 숨기기' }).click();
      await expect.poll(names).toEqual([first, ...before.slice(2)]);
      await expect(page.getByRole('button', { name: '숨긴 팀스페이스 1개' })).toBeVisible();
      // 다른 사용자(윤서연)는 영향 없음
      const ctx2 = await browser.newContext({ timezoneId: 'Asia/Seoul' });
      const p2 = await ctx2.newPage();
      await loginUi(p2, 'yoon.seoyeon');
      // 이전 실행이 만든 비공개 팀스페이스가 앞에 올 수 있다 → 윤서연이 볼 수 있는 팀스페이스일 때만 화면으로 본다
      const yoon = await loginApi('yoon.seoyeon');
      const yoonSees = ((await yoon.call('GET', '/teamspaces')).body.items as any[]).some(
        (x) => x.name === second,
      );
      await yoon.dispose();
      if (yoonSees)
        await expect(
          sidebarTree(p2).getByRole('treeitem', { name: second, exact: true }),
        ).toBeVisible();
      else await expect(sidebarTree(p2).getByRole('treeitem').first()).toBeVisible();
      await expect(p2.getByRole('button', { name: /숨긴 팀스페이스/ })).toHaveCount(0);
      await ctx2.close();
      // 새로 고친 뒤: 순서·숨김 유지 + 숨긴 팀스페이스를 다시 보일 수 있어야 한다
      await page.reload();
      await expect.poll(names).toEqual([first, ...before.slice(2)]);
      await expect(page.getByRole('button', { name: '숨긴 팀스페이스 1개' })).toBeVisible();
      await page.getByRole('button', { name: '숨긴 팀스페이스 1개' }).click();
      // 숨긴 항목은 "이름 (숨김)"으로 보인다
      await tree
        .getByRole('treeitem', { name: `${second} (숨김)`, exact: true })
        .getByRole('button', { name: `팀스페이스 메뉴: ${second}` })
        .click();
      await page.getByRole('menuitem', { name: '사이드바에 다시 보이기' }).click();
      await expect(tree.getByRole('treeitem', { name: second, exact: true })).toBeVisible();
    } finally {
      await s.call('PUT', '/me/sidebar', { teamspaceOrder: [], hiddenTeamspaces: [] });
      await s.dispose();
    }
  });
});
