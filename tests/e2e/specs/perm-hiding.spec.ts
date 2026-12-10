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
import { expect, psql, test } from '../support/fixtures';
import { openDoc, openRt, sleep, until } from '../support/realtime';

// PERM-06 숨김 원칙 (M1 범위: REST·트리·이동 경로·정보·이벤트·공동 편집·파일 URL + 상속 끊김·공유 해제)
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
const GHOST = '00000000-0000-7000-8000-000000000000';

let owner: Session; // 서지후
let outsider: Session; // 강동욱
let closed: { id: string; name: string };
let secret: { id: string; title: string };
let child: { id: string; title: string };
test.beforeAll(async () => {
  owner = await loginApi('seo.jihoo');
  outsider = await loginApi('kang.dongwook');
  closed = await createTeamspace(owner, { name: `숨김 ${uniq()}`, visibility: 'closed' });
  secret = await createPage(owner, { teamspaceId: closed.id }, `비밀 문서 ${uniq()}`);
  child = await createPage(owner, { parentId: secret.id }, `비밀 하위 ${uniq()}`);
});
test.afterAll(async () => {
  await owner?.dispose();
  await outsider?.dispose();
});

const pageRoutes = (id: string): Array<[string, string, unknown?]> => [
  ['GET', `/pages/${id}`],
  ['PATCH', `/pages/${id}`, { fullWidth: true }],
  ['DELETE', `/pages/${id}`],
  ['GET', `/pages/${id}/breadcrumb`],
  ['GET', `/pages/${id}/info`],
  ['GET', `/pages/${id}/move-preview?private=true`],
  ['POST', `/pages/${id}/move`, { private: true }],
  ['POST', `/pages/${id}/duplicate`, {}],
  ['POST', `/pages/${id}/visit`],
  ['POST', `/pages/${id}/blocks/move-to`, { targetPageId: id, blockIds: ['X'] }],
  ['POST', '/pages', { parentId: id, title: 'x' }],
  ['POST', '/collab/tickets', { pageId: id }],
  ['GET', `/pages/${id}/backlinks`],
  ['GET', `/pages/${id}/comments`],
  ['GET', `/pages/${id}/versions`],
  ['GET', `/pages/${id}/access`],
  ['PUT', `/pages/${id}/follow`],
];

test.describe('PERM-06 숨김 원칙', () => {
  test('PERM-06 권한 없는 페이지는 REST 모든 경로에서 없는 페이지와 같은 404', async () => {
    for (const [m, path, b] of pageRoutes(secret.id)) {
      const hidden = await outsider.call(m, path, b);
      const ghost = await outsider.call(
        m,
        path.replace(secret.id, GHOST),
        b === undefined ? undefined : JSON.parse(JSON.stringify(b).replaceAll(secret.id, GHOST)),
      );
      expect(hidden.status, `${m} ${path}`).toBe(404);
      expect(hidden.body, `${m} ${path} body`).toEqual(ghost.body);
    }
    for (const path of [
      `/teamspaces/${closed.id}/tree`,
      `/teamspaces/${closed.id}/tree?parentId=${secret.id}`,
      `/teamspaces/${closed.id}`,
    ]) {
      expect((await outsider.call('GET', path)).status, path).toBe(404);
    }
    const shared = (await outsider.call('GET', '/shared-with-me')).body;
    expect(JSON.stringify(shared)).not.toContain(secret.id);
    // 즐겨찾기에 넣으려 해도 드러나지 않는다
    const fav = await outsider.call('PUT', '/me/favorites', { pageIds: [secret.id] });
    expect(JSON.stringify(fav.body)).not.toContain(secret.title);
    expect(JSON.stringify((await outsider.call('GET', '/me/favorites')).body)).not.toContain(
      secret.id,
    );
    await outsider.call('PUT', '/me/favorites', { pageIds: [] });
  });

  test('PERM-06 화면: 링크를 열면 존재를 드러내지 않는 같은 화면(페이지·이동 경로·트리에 제목 없음)', async ({
    page,
  }) => {
    await loginUi(page, 'kang.dongwook', `p/${child.id}`);
    await expect(
      page.getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeVisible();
    await expect(page.locator('body')).not.toContainText(secret.title);
    await expect(page.locator('body')).not.toContainText(child.title);
    await expect(page.locator('body')).not.toContainText(closed.name);
    const ghost = await page.goto(`${BASE_URL}p/${GHOST}`);
    expect(ghost?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
    ).toBeVisible();
  });

  test('PERM-06 실시간 이벤트: 볼 수 없는 페이지의 생성·제목 변경 이벤트를 받지 않는다', async () => {
    const rtOut = await openRt(outsider);
    const rtIn = await openRt(owner);
    const p = await createPage(owner, { teamspaceId: closed.id }, `이벤트 비밀 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    d.doc.getText('title').insert(0, '바뀐 ');
    await until(() => JSON.stringify(rtIn.events).includes(p.id), 5_000, 'insider got event');
    await until(
      async () => (await owner.call('GET', `/pages/${p.id}`)).body.title.startsWith('바뀐'),
      8_000,
      'title saved',
    );
    await sleep(1500);
    const leak = JSON.stringify(rtOut.frames);
    expect(leak).not.toContain(p.id);
    expect(leak).not.toContain('이벤트 비밀');
    // 재전송(커서)로도 받지 않는다
    test.setTimeout(120_000);
    const r0 = Date.now();
    const rt2 = await openRt(outsider, 0, 90_000);
    test.info().annotations.push({
      type: 'metric',
      description: `cursor=0 재전송 ready까지 ${Date.now() - r0}ms (이벤트 ${rt2.frames.find((f) => f.t === 'ready')?.seq}건 범위, 받은 ev ${rt2.events.length}건)`,
    });
    expect(JSON.stringify(rt2.frames)).not.toContain(p.id);
    // GET /events 백업 경로
    const ev = await outsider.call('GET', '/events?after=0');
    if (ev.status === 200) expect(JSON.stringify(ev.body)).not.toContain(p.id);
    test.info().annotations.push({ type: 'note', description: `GET /events → ${ev.status}` });
    for (const c of [rtOut, rtIn, rt2]) c.close();
    d.destroy();
  });

  test('PERM-06 공동 편집: 티켓은 404, 내 티켓으로 남의 문서 이름을 열어도 거부', async () => {
    expect((await outsider.call('POST', '/collab/tickets', { pageId: secret.id })).status).toBe(
      404,
    );
    const mine = await createPage(outsider, { private: true }, `내 문서 ${uniq()}`);
    const t = await outsider.call('POST', '/collab/tickets', { pageId: mine.id });
    const c = await openDoc(outsider, secret.id, {
      waitSync: false,
      ticket: t.body.ticket,
      documentName: `page:${secret.id}`,
    });
    await until(() => c.authFailed !== null || c.closed !== null, 5_000, 'rejected');
    expect(c.provider.isSynced).toBe(false);
    expect(c.doc.getXmlFragment('default').length).toBe(0);
    c.destroy();
  });

  test('PERM-06 상속 끊긴 페이지(시드 "인사 평가 기준 (제한)")는 상위 팀스페이스 멤버에게도 404', async () => {
    const choi = await loginApi('oh.sungmin'); // 경영지원 멤버, 제한 페이지 부여 없음
    const restricted = psql(`SELECT id FROM pages WHERE title='인사 평가 기준 (제한)'`);
    const below = psql(`SELECT id FROM pages WHERE title='2026 평가 일정'`);
    const parent = psql(`SELECT id FROM pages WHERE title='인사'`);
    expect((await choi.call('GET', `/pages/${parent}`)).status).toBe(200);
    for (const id of [restricted, below]) {
      for (const p of [`/pages/${id}`, `/pages/${id}/breadcrumb`, `/pages/${id}/info`])
        expect((await choi.call('GET', p)).status, p).toBe(404);
      expect((await choi.call('POST', '/collab/tickets', { pageId: id })).status).toBe(404);
    }
    await choi.dispose();
  });

  test('PERM-06 공유 해제·멤버 제외 후에는 같은 링크가 404로 바뀐다(이미 열린 연결도)', async () => {
    const p = await createPage(owner, { teamspaceId: closed.id }, `공유해제 ${uniq()}`);
    const g = await owner.call('POST', `/pages/${p.id}/grants`, {
      subjectType: 'user',
      subjectId: uid('kang.dongwook'),
      role: 'edit',
    });
    test.skip(g.status === 404, 'PERM-04 부여 API 없음(M3) — 멤버 제외로 대체 확인은 WS-03 테스트');
    expect(g.status).toBeLessThan(300);
    expect((await outsider.call('GET', `/pages/${p.id}`)).status).toBe(200);
    const doc = await openDoc(outsider, p.id);
    const grantId = g.body.access.entries.find(
      (e: any) => e.subject.id === uid('kang.dongwook') && e.source.type === 'direct',
    ).source.grantId;
    const del = await owner.call('DELETE', `/pages/${p.id}/grants/${grantId}`);
    expect(del.status).toBeLessThan(300);
    expect((await outsider.call('GET', `/pages/${p.id}`)).status).toBe(404);
    await until(() => doc.closed !== null || doc.authFailed !== null, 5_000, 'open connection cut');
    doc.destroy();
  });

  test('PERM-06 비활성화된 멤버는 REST·실시간·공동 편집에서 끊긴다', async () => {
    const admin = await loginApi('admin');
    const victim = await loginApi('yoon.seoyeon');
    const id = uid('yoon.seoyeon');
    const probe = await admin.call('PATCH', `/admin/members/${id}`, { active: false });
    test.skip(
      probe.status === 404 || probe.status === 405,
      `ADM-01 비활성화 API 없음(${probe.status}) — ADM 단계`,
    );
    try {
      expect(probe.status).toBeLessThan(300);
      expect((await victim.call('GET', '/bootstrap')).status).toBe(401);
    } finally {
      await admin.call('PATCH', `/admin/members/${id}`, { active: true });
      await admin.dispose();
      await victim.dispose();
    }
  });
});
