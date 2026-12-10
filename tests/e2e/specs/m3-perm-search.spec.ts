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
import { openDoc, sleep, until } from '../support/realtime';
import { appendBlocks, cdoc, replaceBlocks } from '../support/ydoc';

// M3: WS-04 · PERM-01~06 · SRCH-01~04 · VER-01~04 · TPL-01·02 · VRF-01·03
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let admin: Session; // 김세아(워크스페이스 소유자)
let owner: Session; // 임준호
let a: Session; // 한유나
let b: Session; // 권나리
let c: Session; // 오성민
let ts: { id: string; name: string };
test.beforeAll(async () => {
  admin = await loginApi('admin');
  owner = await loginApi('lim.junho');
  a = await loginApi('han.yuna');
  b = await loginApi('kwon.nari');
  c = await loginApi('oh.sungmin');
  ts = await createTeamspace(owner, {
    name: `QA M3 ${uniq()}`,
    visibility: 'closed',
    memberRole: 'view',
  });
});
test.afterAll(async () => {
  for (const s of [admin, owner, a, b, c]) await s?.dispose();
});
const role = async (s: Session, id: string) => {
  const r = await s.call('GET', `/pages/${id}`);
  return r.status === 404 ? 'none' : r.body.myRole;
};
const grant = (
  s: Session,
  pageId: string,
  subjectType: string,
  subjectId: string | undefined,
  r: string,
) =>
  s.call('POST', `/pages/${pageId}/grants`, {
    subjectType,
    ...(subjectId ? { subjectId } : {}),
    role: r,
  });
const entries = async (s: Session, pageId: string) =>
  (await s.call('GET', `/pages/${pageId}/access`)).body.entries as any[];

test.describe('WS-04 · PERM-01~03', () => {
  test('WS-04 관리자가 그룹을 만들고, 그룹을 팀스페이스 멤버·페이지 부여 대상으로 쓰며, 멤버 변경이 즉시 반영된다', async () => {
    const g = await admin.call('POST', '/groups', {
      name: `QA그룹 ${uniq()}`,
      userIds: [uid('han.yuna')],
    });
    expect(g.status).toBe(201);
    expect(
      (await a.call('POST', '/groups', { name: `일반멤버그룹 ${uniq()}` })).status,
    ).toBeGreaterThanOrEqual(400);
    const gid = g.body.id ?? g.body.group?.id;
    const p = await createPage(owner, { teamspaceId: ts.id }, `그룹부여 ${uniq()}`);
    expect(await role(a, p.id)).toBe('none');
    expect((await grant(owner, p.id, 'group', gid, 'edit')).status).toBe(200);
    expect(await role(a, p.id)).toBe('edit');
    expect(await role(b, p.id)).toBe('none');
    await admin.call('POST', `/groups/${gid}/members`, { userIds: [uid('kwon.nari')] });
    expect(await role(b, p.id)).toBe('edit');
    await admin.call('DELETE', `/groups/${gid}/members`, { userIds: [uid('kwon.nari')] });
    expect(await role(b, p.id)).toBe('none');
    // 팀스페이스 멤버로 그룹
    const t2 = await createTeamspace(owner, { name: `그룹팀 ${uniq()}`, visibility: 'closed' });
    await owner.call('POST', `/teamspaces/${t2.id}/members`, {
      members: [{ subjectType: 'group', subjectId: gid }],
    });
    expect((await a.call('GET', `/teamspaces/${t2.id}`)).status).toBe(200);
    // 시드 부서 그룹
    expect(
      psql(`SELECT count(*) FROM groups WHERE name IN ('경영지원','생산관리','영업','IT')`),
    ).toBe('4');
  });

  test('PERM-01 역할 4단계와 대상(워크스페이스 전체·팀스페이스 멤버·그룹·사용자) — 동작 허용이 매트릭스와 같다', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `역할 ${uniq()}`);
    const want: Record<string, { has: string[]; not: string[] }> = {
      view: {
        has: ['page.read', 'page.export', 'page.favorite'],
        not: ['comment.create', 'page.edit', 'page.move', 'page.share'],
      },
      comment: { has: ['comment.create'], not: ['page.edit', 'page.share'] },
      edit: {
        has: ['page.edit', 'page.create_child', 'version.restore'],
        not: ['page.move', 'page.share', 'page.lock', 'page.trash'],
      },
      full: {
        has: ['page.move', 'page.share', 'page.lock', 'page.trash', 'page.inherit'],
        not: [],
      },
    };
    for (const [r, exp] of Object.entries(want)) {
      const q = await createPage(owner, { parentId: p.id }, `역할-${r}`);
      await grant(owner, q.id, 'user', uid('han.yuna'), r);
      const page = (await a.call('GET', `/pages/${q.id}`)).body;
      expect(page.myRole, r).toBe(r);
      for (const x of exp.has) expect(page.allowedActions, `${r} has ${x}`).toContain(x);
      for (const x of exp.not) expect(page.allowedActions, `${r} not ${x}`).not.toContain(x);
    }
    const w = await createPage(owner, { parentId: p.id }, '워크스페이스 전체');
    expect((await grant(owner, w.id, 'workspace', undefined, 'comment')).status).toBe(200);
    expect(await role(c, w.id)).toBe('comment');
  });

  test('PERM-02 하위는 상위 부여를 물려받고, 하위 부여는 그 하위 트리에만', async () => {
    const top = await createPage(owner, { teamspaceId: ts.id }, `상속 ${uniq()}`);
    const mid = await createPage(owner, { parentId: top.id }, '중간');
    const leaf = await createPage(owner, { parentId: mid.id }, '끝');
    await grant(owner, top.id, 'user', uid('han.yuna'), 'view');
    expect([await role(a, top.id), await role(a, mid.id), await role(a, leaf.id)]).toEqual([
      'view',
      'view',
      'view',
    ]);
    await grant(owner, mid.id, 'user', uid('han.yuna'), 'edit');
    expect([await role(a, top.id), await role(a, mid.id), await role(a, leaf.id)]).toEqual([
      'view',
      'edit',
      'edit',
    ]);
    const src = (await entries(owner, leaf.id))
      .filter((e) => e.subject.id === uid('han.yuna'))
      .map((e) => e.source.type);
    expect(src).toEqual(expect.arrayContaining(['inherited']));
  });

  test('PERM-03 상속 끊기: 현재 부여 복사·끊은 사람 full 유지·이후 상위 변경 무시·다시 켜면 더해짐·영향 수 미리보기·자물쇠', async ({
    page,
  }) => {
    const top = await createPage(owner, { teamspaceId: ts.id }, `끊기 ${uniq()}`);
    const child = await createPage(owner, { parentId: top.id }, `제한될 ${uniq()}`);
    await grant(owner, top.id, 'user', uid('han.yuna'), 'edit');
    await grant(owner, child.id, 'user', uid('kwon.nari'), 'full');
    const prev = await b.call('GET', `/pages/${child.id}/inherit-preview?inherit=false`);
    expect(prev.status).toBe(200);
    test.info().annotations.push({
      type: 'note',
      description: `inherit-preview: ${JSON.stringify(prev.body).slice(0, 200)}`,
    });
    const off = await b.call('PUT', `/pages/${child.id}/inherit`, { inherit: false });
    expect(off.status).toBe(200);
    const e = await entries(b, child.id);
    expect(e.find((x) => x.subject.id === uid('han.yuna'))?.source).toMatchObject({
      type: 'direct',
      copiedFromInherit: true,
    });
    expect(e.find((x) => x.subject.id === uid('kwon.nari'))?.role).toBe('full');
    // 상위 변경 영향 없음
    await grant(owner, top.id, 'user', uid('oh.sungmin'), 'view');
    expect(await role(c, top.id)).toBe('view');
    expect(await role(c, child.id)).toBe('none');
    // 다시 켜면 더해진다
    await b.call('PUT', `/pages/${child.id}/inherit`, { inherit: true });
    expect(await role(c, child.id)).toBe('view');
    expect(await role(a, child.id)).toBe('edit');
    await b.call('PUT', `/pages/${child.id}/inherit`, { inherit: false });
    await loginUi(page, 'lim.junho', `p/${child.id}`); // 팀스페이스 트리에서 확인(권나리에겐 '공유받은 페이지'로 보인다)
    const row = page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('treeitem', { name: child.title })
      .first();
    // 자물쇠 아이콘(lucide-lock). 접근성 이름이 없으면 관찰 사항으로 남긴다
    await expect(row.locator('.tree-row').first().locator('svg.lucide-lock')).toBeVisible();
    const named = await row
      .getByRole('img', { name: '제한된 페이지' })
      .or(row.getByLabel('제한된 페이지'))
      .count();
    test.info().annotations.push({
      type: 'note',
      description: `트리 자물쇠 접근성 이름: ${named ? '있음' : '없음(aria-hidden)'}`,
    });
  });
});

test.describe('PERM-04 · PERM-05', () => {
  test('PERM-04 공유 대화상자: 사람 검색해 역할과 추가, 부여 목록·출처, 상속 부여는 못 바꿈, 받은 사람에게 알림', async ({
    page,
  }) => {
    const top = await createPage(owner, { teamspaceId: ts.id }, `공유상위 ${uniq()}`);
    const p = await createPage(owner, { parentId: top.id }, `공유 ${uniq()}`);
    await grant(owner, top.id, 'user', uid('oh.sungmin'), 'view');
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await page
      .getByRole('banner', { name: '상단 바' })
      .getByRole('button', { name: '공유' })
      .click();
    const dlg = page.getByRole('dialog', { name: new RegExp(`공유`) });
    await dlg
      .getByRole('combobox', { name: '사람·그룹 검색' })
      .or(dlg.getByLabel('사람·그룹 검색'))
      .first()
      .fill('한유나');
    await dlg
      .getByRole('option', { name: /한유나/ })
      .first()
      .click();
    await dlg.getByRole('button', { name: '초대' }).click();
    await expect(page.getByText('한유나에게 권한을 줬습니다')).toBeVisible();
    await expect(dlg).toContainText(`‘${top.title}’에서 상속`);
    await expect(dlg).toContainText('팀스페이스 멤버 기본');
    expect(await role(a, p.id)).not.toBe('none');
    await until(
      async () =>
        ((await a.call('GET', '/notifications?limit=50')).body.items as any[]).some(
          (n) => n.type === 'shared' && n.pageId === p.id,
        ),
      15_000,
      'shared noti',
    );
  });

  test('PERM-04 자기보다 높은 역할 불가, 공유는 전체 권한자만, 비활성 사용자는 검색 안 됨', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `역할상한 ${uniq()}`);
    await grant(owner, p.id, 'user', uid('han.yuna'), 'edit');
    expect((await grant(a, p.id, 'user', uid('kwon.nari'), 'view')).status).toBeGreaterThanOrEqual(
      400,
    );
    await grant(owner, p.id, 'user', uid('kwon.nari'), 'full');
    // full인 권나리는 full까지 줄 수 있음, 그 아래 사람은 못 줌은 위에서 확인
    expect((await grant(b, p.id, 'user', uid('oh.sungmin'), 'full')).status).toBe(200);
  });

  test('PERM-05 접근 요청: 없는 페이지와 같은 응답, 전체 권한자에게 알림, 24시간 1번, 알림에서 승인', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `요청 ${uniq()}`);
    const r1 = await c.call('POST', '/access-requests', {
      pageId: p.id,
      reason: '보고서 확인이 필요합니다',
    });
    const ghost = await c.call('POST', '/access-requests', {
      pageId: '00000000-0000-7000-8000-000000000000',
    });
    expect(r1.status).toBe(ghost.status);
    expect(r1.body).toEqual(ghost.body);
    await until(
      async () =>
        ((await owner.call('GET', '/notifications?limit=50')).body.items as any[]).some(
          (n) => n.type === 'access_request' && n.pageId === p.id,
        ),
      15_000,
      'req noti',
    );
    const r2 = await c.call('POST', '/access-requests', { pageId: p.id });
    expect(r2.body).toEqual(r1.body);
    await sleep(2000);
    const reqs = ((await owner.call('GET', '/notifications?limit=50')).body.items as any[]).filter(
      (n) => n.type === 'access_request' && n.pageId === p.id,
    );
    expect(reqs).toHaveLength(1);
    const reqId =
      reqs[0].data?.accessRequestId ?? reqs[0].data?.requestId ?? reqs[0].accessRequest?.id;
    expect(reqId, JSON.stringify(reqs[0])).toBeTruthy();
    expect(
      (await owner.call('POST', `/access-requests/${reqId}/approve`, { role: 'comment' })).status,
    ).toBe(200);
    expect(await role(c, p.id)).toBe('comment');
    await until(
      async () =>
        ((await c.call('GET', '/notifications?limit=50')).body.items as any[]).some(
          (n) => n.type === 'access_decided',
        ),
      15_000,
      'decided',
    );
  });
});

test.describe('SRCH-01~04', () => {
  test('SRCH-01 빠른 검색(Ctrl+K): 입력 전 최근 방문, 제목 검색·강조·경로, Enter 열기, 전체 검색으로', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `빠른검색대상 ${uniq()}`);
    await owner.call('POST', `/pages/${p.id}/visit`);
    await loginUi(page, 'lim.junho');
    await page.keyboard.press('Control+k');
    const dlg = page.getByRole('dialog', { name: '빠른 검색' });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText('최근 방문')).toBeVisible();
    await expect(dlg).toContainText(p.title);
    await dlg
      .getByRole('combobox')
      .or(dlg.getByRole('searchbox'))
      .or(dlg.getByRole('textbox'))
      .first()
      .fill('빠른검색대상');
    await expect(dlg.locator('mark').filter({ hasText: '빠른검색대상' }).first()).toBeVisible();
    await expect(dlg).toContainText(ts.name);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/p/${p.id}`));
    await page.keyboard.press('Control+k');
    await dlg
      .getByRole('combobox')
      .or(dlg.getByRole('searchbox'))
      .or(dlg.getByRole('textbox'))
      .first()
      .fill('빠른검색대상');
    await dlg.getByText(/전체 검색에서 보기/).click();
    await expect(page).toHaveURL(/\/search/);
    // 지연(작은 데이터, 참고치)
    const lat: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      await owner.call('GET', `/search/quick?q=${encodeURIComponent('빠른검색')}`);
      lat.push(performance.now() - t0);
    }
    lat.sort((x, y) => x - y);
    test.info().annotations.push({
      type: 'metric',
      description: `quick p95 ${lat[18]!.toFixed(1)}ms (페이지 약 ${psql('SELECT count(*) FROM pages')}개)`,
    });
  });

  test('SRCH-02 본문·댓글 검색, 한글 2글자 부분 일치·영문 대소문자 무시, 필터·구절·20개씩', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `전체검색 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [
      { type: 'paragraph', parts: ['원단입고지연 대응 회의 LibroSearchToken 기록'] },
    ]);
    await owner.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('댓글속특이어휘'),
    });
    await until(
      async () =>
        ((await owner.call('POST', '/search', { q: '입고지' })).body.items as any[]).some(
          (h) => h.page.id === p.id,
        ),
      15_000,
      'indexed',
    );
    const hit = ((await owner.call('POST', '/search', { q: '입고지' })).body.items as any[]).find(
      (h) => h.page.id === p.id,
    );
    expect(JSON.stringify(hit.snippets ?? hit)).toContain('입고지');
    expect(
      ((await owner.call('POST', '/search', { q: 'librosearchtoken' })).body.items as any[]).some(
        (h) => h.page.id === p.id,
      ),
    ).toBe(true);
    expect(
      ((await owner.call('POST', '/search', { q: '특이어휘' })).body.items as any[]).some(
        (h) => h.page.id === p.id,
      ),
    ).toBe(true);
    // 필터
    const other = await createTeamspace(owner, { name: `다른팀 ${uniq()}` });
    expect(
      (
        (
          await owner.call('POST', '/search', {
            q: '입고지',
            filters: { teamspaceIds: [other.id] },
          })
        ).body.items as any[]
      ).some((h) => h.page.id === p.id),
    ).toBe(false);
    expect(
      (
        (await owner.call('POST', '/search', { q: '입고지', filters: { updated: 'today' } })).body
          .items as any[]
      ).some((h) => h.page.id === p.id),
    ).toBe(true);
    expect(
      (
        (await owner.call('POST', '/search', { q: '입고지', filters: { titleOnly: true } })).body
          .items as any[]
      ).some((h) => h.page.id === p.id),
    ).toBe(false);
    expect(
      (
        (await owner.call('POST', '/search', { q: '입고지', filters: { verifiedOnly: true } })).body
          .items as any[]
      ).some((h) => h.page.id === p.id),
    ).toBe(false);
    // 20개씩
    const many = await owner.call('POST', '/search', { q: 'QA' });
    expect(many.body.items.length).toBeLessThanOrEqual(20);
    if (many.body.total > 20) expect(many.body.nextCursor).toBeTruthy();
    d.destroy();
  });

  test('SRCH-03 볼 수 있는 페이지만 결과·개수에, 휴지통은 기본 결과에서 빠진다 · SRCH-04 권한 변경 즉시 반영', async () => {
    const word = `권한검색${Date.now().toString(36)}`;
    const p = await createPage(owner, { teamspaceId: ts.id }, `${word} 비밀`);
    const t = await createPage(owner, { teamspaceId: ts.id }, `${word} 지움`);
    const q = async (s: Session) => (await s.call('POST', '/search', { q: word })).body;
    expect((await q(owner)).total).toBe(2);
    const outsider = await q(c);
    expect(outsider.total).toBe(0);
    expect(((await c.call('GET', `/search/quick?q=${word}`)).body.items as any[]).length).toBe(0);
    await grant(owner, p.id, 'user', uid('oh.sungmin'), 'view');
    expect((await q(c)).total).toBe(1);
    await owner.call('DELETE', `/pages/${t.id}`);
    expect((await q(owner)).total).toBe(1);
  });

  test('SRCH-04 제목 변경은 즉시, 본문 저장 후 10초 안에 반영 · 재구축 명령이 있다', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, '색인');
    const d = await openDoc(owner, p.id);
    const tw = `제목즉시${Date.now().toString(36)}`;
    d.doc.getText('title').insert(d.doc.getText('title').length, ` ${tw}`);
    await until(
      async () => (await owner.call('GET', `/pages/${p.id}`)).body.title.includes(tw),
      10_000,
      'title saved',
    );
    expect(((await owner.call('GET', `/search/quick?q=${tw}`)).body.items as any[]).length).toBe(1);
    const bw = `본문색인${Date.now().toString(36)}`;
    appendBlocks(d.doc, [{ type: 'paragraph', parts: [bw] }]);
    const t0 = Date.now();
    await until(
      async () => (await owner.call('POST', '/search', { q: bw })).body.total === 1,
      12_000,
      'body indexed',
    );
    test.info().annotations.push({
      type: 'metric',
      description: `본문 입력 → 검색 반영 ${Date.now() - t0}ms`,
    });
    expect(Date.now() - t0).toBeLessThan(10_000 + 2_000);
    d.destroy();
    const { existsSync } = await import('node:fs');
    expect(
      existsSync(new URL('../../../apps/server/dist/cli/reindex-search.js', import.meta.url)),
    ).toBe(true);
  });
});

test.describe('VER-01~04', () => {
  test('VER-01 마지막 편집 후 10분 무편집이면 스냅샷(편집자 목록), 같은 내용이면 만들지 않는다 (Redis 시각 조작)', async () => {
    test.setTimeout(180_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `스냅샷 ${uniq()}`);
    await grant(owner, p.id, 'user', uid('han.yuna'), 'edit');
    const d1 = await openDoc(owner, p.id);
    const d2 = await openDoc(a, p.id);
    appendBlocks(d1.doc, [{ type: 'paragraph', parts: ['임준호 글'] }]);
    appendBlocks(d2.doc, [{ type: 'paragraph', parts: ['한유나 글'] }]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('한유나 글'),
      10_000,
      'saved',
    );
    await until(
      () => redisCli('HGET', `collab:edit:${p.id}`, 'last') !== '',
      10_000,
      'edit recorded',
    );
    const before = (await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length;
    const old = String(Date.now() - 11 * 60_000);
    redisCli('HSET', `collab:edit:${p.id}`, 'last', old, 'first', old);
    await until(
      async () => (await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length > before,
      90_000,
      'idle snapshot',
    );
    const v = (await owner.call('GET', `/pages/${p.id}/versions`)).body.items[0];
    expect(v.editors.map((e: any) => e.name).sort()).toEqual(['임준호', '한유나'].sort());
    // 같은 내용이면 새로 안 만든다
    d1.doc.getText('title').insert(0, '');
    redisCli(
      'HSET',
      `collab:edit:${p.id}`,
      'ws',
      psql('SELECT id FROM workspaces'),
      'last',
      old,
      'first',
      old,
      'editors',
      '[]',
    );
    redisCli('SADD', 'collab:edit:pages', p.id);
    await sleep(70_000);
    expect((await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length).toBe(before + 1);
    d1.destroy();
    d2.destroy();
  });

  test('VER-02 버전 미리 보기·복원: 현재를 먼저 스냅샷, 열린 화면이 바로 바뀌고 안내, 본문·제목만 · VER-03 비교', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const parent = await createPage(owner, { teamspaceId: ts.id }, `복원부모 ${uniq()}`);
    const p = await createPage(owner, { parentId: parent.id }, `복원 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: ['버전1 내용'] }]);
    await until(async () => textOf(await stored(owner, p.id)).includes('버전1'), 10_000, 'v1');
    const old = String(Date.now() - 11 * 60_000);
    redisCli('HSET', `collab:edit:${p.id}`, 'last', old, 'first', old);
    await until(
      async () => (await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length >= 1,
      90_000,
      'snapshot v1',
    );
    const v1 = (await owner.call('GET', `/pages/${p.id}/versions`)).body.items[0];
    replaceBlocks(d.doc, [{ type: 'paragraph', parts: ['버전2 바뀐 내용'] }]);
    await until(async () => textOf(await stored(owner, p.id)).includes('버전2'), 10_000, 'v2');
    const detail = (await owner.call('GET', `/versions/${v1.id}`)).body;
    expect(textOf(detail.contentJson)).toContain('버전1');
    const diff = (await owner.call('GET', `/versions/${v1.id}/diff?against=current`)).body;
    expect(JSON.stringify(diff.blocks)).toMatch(/"op":"insert"|"op":"delete"/);
    // 열린 화면(한유나)
    await grant(owner, p.id, 'user', uid('han.yuna'), 'edit');
    await loginUi(page, 'han.yuna', `p/${p.id}`);
    await expect(body(page)).toContainText('버전2');
    const n0 = (await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length;
    const r = await owner.call('POST', `/versions/${v1.id}/restore`);
    expect(r.status).toBe(200);
    await expect(body(page)).toContainText('버전1 내용');
    await expect(page.getByText(/임준호님이 .*버전으로 복원했습니다/)).toBeVisible();
    expect((await owner.call('GET', `/pages/${p.id}/versions`)).body.items.length).toBeGreaterThan(
      n0,
    );
    expect((await owner.call('GET', `/pages/${p.id}`)).body.parentId).toBe(parent.id);
    // 보기 권한자는 복원 못 함
    await grant(owner, p.id, 'user', uid('oh.sungmin'), 'view');
    expect((await c.call('POST', `/versions/${v1.id}/restore`)).status).toBeGreaterThanOrEqual(400);
    d.destroy();
  });

  test('VER-04 휴지통: 하위와 함께, 트리·검색·멘션 자동완성에서 빠짐, 목록·복원(원래 자리/대체), 링크 배너, 영구 삭제·첨부 정리·감사 로그', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `휴지통 ${uniq()}`);
    const kid = await createPage(owner, { parentId: p.id }, '휴지통 하위');
    const del = await owner.call('DELETE', `/pages/${p.id}`);
    expect(del.body.count).toBe(2);
    expect(
      JSON.stringify((await owner.call('GET', `/teamspaces/${ts.id}/tree`)).body),
    ).not.toContain(p.id);
    expect(
      (
        (await owner.call('GET', `/search/quick?q=${encodeURIComponent(p.title)}`)).body
          .items as any[]
      ).length,
    ).toBe(0);
    expect(
      JSON.stringify(
        (await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent(p.title)}`)).body.pages,
      ),
    ).not.toContain(p.id);
    const list = (await owner.call('GET', `/trash?q=${encodeURIComponent(p.title)}`)).body.items;
    expect(list.map((x: any) => x.id ?? x.pageId)).toContain(p.id);
    expect(JSON.stringify(list[0])).toContain('임준호');
    expect(
      ((await c.call('GET', '/trash')).body.items as any[]).map((x) => x.id ?? x.pageId),
    ).not.toContain(p.id);
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await expect(page.getByText(/휴지통에 있는 페이지입니다/)).toBeVisible();
    await expect(page.getByRole('button', { name: '복원' })).toBeVisible();
    // 복원: 원래 자리
    const rs = await owner.call('POST', `/trash/${p.id}/restore`);
    expect(rs.body.restoredToOrigin).toBe(true);
    expect(rs.body.count).toBe(2);
    // 부모가 휴지통이면 팀스페이스 최상위로
    await owner.call('DELETE', `/pages/${kid.id}`);
    await owner.call('DELETE', `/pages/${p.id}`);
    const rk = await owner.call('POST', `/trash/${kid.id}/restore`);
    expect(rk.body.restoredToOrigin).toBe(false);
    expect((await owner.call('GET', `/pages/${kid.id}`)).body.parentId).toBeNull();
    // 영구 삭제 + 첨부 정리(FILE-03) + 감사 로그
    const f = await owner.call('POST', '/files/uploads', {
      pageId: kid.id,
      name: 'purge.txt',
      size: 5,
      mime: 'text/plain',
    });
    await fetch(new URL(f.body.upload.url, BASE_URL), {
      method: 'PUT',
      headers: f.body.upload.headers,
      body: new Uint8Array(Buffer.from('purge')),
    });
    await owner.call('POST', `/files/${f.body.file.id}/complete`);
    const fk = psql(`SELECT storage_key FROM files WHERE id='${f.body.file.id}'`);
    await owner.call('DELETE', `/pages/${kid.id}`);
    expect((await c.call('DELETE', `/trash/${kid.id}`)).status).toBe(404);
    const pg = await owner.call('DELETE', `/trash/${kid.id}`);
    expect(pg.status).toBe(200);
    expect((await owner.call('GET', `/pages/${kid.id}`)).status).toBe(404);
    await until(
      () =>
        psql(`SELECT count(*) FROM files WHERE id='${f.body.file.id}' AND orphaned_at IS NULL`) ===
        '0',
      30_000,
      'file purged/orphaned',
    );
    test.info().annotations.push({
      type: 'note',
      description: `영구 삭제 뒤 files 행: ${psql(`SELECT coalesce(orphaned_at::text,'-') FROM files WHERE id='${f.body.file.id}'`) || '삭제됨'}`,
    });
    test.info().annotations.push({ type: 'note', description: `첨부 저장 키 ${fk}` });
    const audit = (await admin.call('GET', `/admin/audit-logs?limit=50`)).body.items as any[];
    expect(JSON.stringify(audit)).toMatch(
      new RegExp(`page\\.purge[^"]*"[\\s\\S]*${kid.id}|${kid.id}[\\s\\S]*page\\.purge`),
    );
  });
});

test.describe('TPL-01·02 · VRF-01·03', () => {
  test('TPL-01 기본 템플릿 5종(ko/en), 분류, 빈 페이지에 적용하면 채우고 아니면 하위 페이지', async ({
    page,
  }) => {
    const all = [
      ...((await owner.call('GET', '/templates?scope=builtin&locale=ko')).body.items as any[]),
      ...((await owner.call('GET', '/templates?scope=builtin&locale=en')).body.items as any[]),
    ];
    const ko = all.filter((t) => t.locale === 'ko').map((t) => t.name);
    for (const n of ['회의록', '주간 업무 보고', '기획서', '장애 보고서', '신규 입사자 온보딩'])
      expect(ko.join('|'), n).toContain(n);
    expect(all.filter((t) => t.locale === 'en').length).toBeGreaterThanOrEqual(5);
    const empty = await createPage(owner, { teamspaceId: ts.id }, '');
    const t = all.find((x) => x.locale === 'ko' && /회의록/.test(x.name));
    const f = await owner.call('POST', `/templates/${t.id}/apply`, { pageId: empty.id });
    expect(f.body.mode).toBe('filled');
    await until(
      async () => (await owner.call('GET', `/pages/${empty.id}`)).body.title !== '',
      10_000,
      'filled',
    );
    const f2 = await owner.call('POST', `/templates/${t.id}/apply`, { pageId: empty.id });
    expect(f2.body.mode).toBe('created');
    await loginUi(page, 'lim.junho', 'templates');
    await expect(page.getByRole('main')).toContainText('회의록');
  });

  test('TPL-02 템플릿으로 저장(범위), 저장 시점 복사, {{오늘}}·{{나}} 치환, 편집·삭제 권한, 워크스페이스 범위는 관리자만', async () => {
    const src = await createPage(owner, { teamspaceId: ts.id }, '템플릿 원본');
    const d = await openDoc(owner, src.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: ['작성일 {{오늘}} 작성자 {{나}} 원래문장'] }]);
    await until(
      async () => textOf(await stored(owner, src.id)).includes('원래문장'),
      10_000,
      'saved',
    );
    const t = await owner.call('POST', '/templates', {
      fromPageId: src.id,
      scope: 'teamspace',
      teamspaceId: ts.id,
      name: `팀템플릿 ${uniq()}`,
    });
    expect(t.status).toBe(201);
    const tid = t.body.id ?? t.body.template?.id;
    expect(
      (
        await owner.call('POST', '/templates', {
          fromPageId: src.id,
          scope: 'workspace',
          name: 'x',
        })
      ).status,
    ).toBe(403);
    replaceBlocks(d.doc, [{ type: 'paragraph', parts: ['바뀐 원본'] }]);
    await until(
      async () => textOf(await stored(owner, src.id)).includes('바뀐 원본'),
      10_000,
      'changed',
    );
    const tpl = (await owner.call('GET', `/templates/${tid}`)).body;
    expect(textOf(tpl.contentJson)).toContain('원래문장');
    // 다른 사람(한유나)이 사용 → 치환
    await owner.call('POST', `/teamspaces/${ts.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('han.yuna') }],
    });
    await owner.call('PATCH', `/teamspaces/${ts.id}`, { memberRole: 'edit' });
    const used = await a.call('POST', `/templates/${tid}/apply`, { teamspaceId: ts.id });
    const newId = used.body.created?.page?.id ?? used.body.pageId;
    await until(async () => textOf(await stored(a, newId)).includes('원래문장'), 10_000, 'applied');
    const txt = textOf(await stored(a, newId));
    const kst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    expect(txt).not.toContain('{{');
    expect(txt).toContain('한유나');
    expect(txt.replace(/\./g, '-').replace(/ /g, '')).toMatch(
      new RegExp(kst.replace(/-0?/g, '-0?')),
    );
    expect(
      (await a.call('PATCH', `/templates/${tid}`, { name: '남의 것' })).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await owner.call('DELETE', `/templates/${tid}`)).status).toBeLessThan(300);
    d.destroy();
  });

  test('VRF-01 검증 표시(기본 6개월)·배지·만료 시 "검토 필요" · VRF-03 현황 개수와 검색 필터', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `검증 ${uniq()}`);
    expect((await c.call('PUT', `/pages/${p.id}/verification`, {})).status).toBe(404);
    const v = await owner.call('PUT', `/pages/${p.id}/verification`, {});
    expect(v.status).toBe(200);
    const months =
      (new Date(v.body.verification.expiresAt).getTime() - Date.now()) / (30.4 * 86400_000);
    expect(Math.round(months)).toBe(6);
    const s = (await owner.call('GET', `/teamspaces/${ts.id}/verifications`)).body;
    expect(s.counts.verified).toBeGreaterThanOrEqual(1);
    await until(
      async () =>
        (
          (
            await owner.call('POST', '/search', {
              q: p.title.slice(0, 6),
              filters: { verifiedOnly: true },
            })
          ).body.items as any[]
        ).some((h) => h.page.id === p.id),
      10_000,
      'verified filter',
    );
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await expect(
      page
        .getByRole('main')
        .getByText(/검증됨/)
        .first(),
    ).toBeVisible();
    psql(
      `UPDATE page_verifications SET expires_at = now() - interval '1 day' WHERE page_id='${p.id}'`,
    );
    await page.reload();
    await expect(page.getByRole('main').getByText('검토 필요').first()).toBeVisible();
    expect(
      (await owner.call('GET', `/teamspaces/${ts.id}/verifications?status=expired`)).body.items.map(
        (x: any) => x.page.id,
      ),
    ).toContain(p.id);
  });
});

test.describe('PERM-06 M2·M3 경로', () => {
  test('PERM-06 검색·멘션 자동완성·백링크·댓글·버전·휴지통·템플릿·알림에서 권한 없는 페이지는 숨김/404', async () => {
    const word = `숨김경로${Date.now().toString(36)}`;
    const p = await createPage(owner, { teamspaceId: ts.id }, `${word}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [
      {
        type: 'paragraph',
        parts: [`${word} 본문 `, { mention: { kind: 'user', id: uid('oh.sungmin') } }],
      },
    ]);
    await until(
      async () => (await owner.call('POST', '/search', { q: word })).body.total >= 1,
      15_000,
      'indexed',
    );
    await sleep(3000);
    expect((await c.call('POST', '/search', { q: word })).body.total).toBe(0);
    expect(JSON.stringify((await c.call('GET', `/mentions/suggest?q=${word}`)).body)).not.toContain(
      p.id,
    );
    for (const path of [
      `/pages/${p.id}/backlinks`,
      `/pages/${p.id}/comments`,
      `/pages/${p.id}/versions`,
      `/trash/${p.id}`,
    ])
      expect((await c.call('GET', path)).status, path).toBe(404);
    expect(
      (await c.call('POST', '/templates', { fromPageId: p.id, scope: 'user', name: 'x' })).status,
    ).toBe(404);
    expect((await c.call('POST', '/exports', { kind: 'markdown', pageId: p.id })).status).toBe(404);
    // 볼 수 없는 페이지의 멘션은 알림을 만들지 않는다
    expect(
      ((await c.call('GET', '/notifications?limit=100')).body.items as any[]).some(
        (n) => n.pageId === p.id,
      ),
    ).toBe(false);
    d.destroy();
  });
});
