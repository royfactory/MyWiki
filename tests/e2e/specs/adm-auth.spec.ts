import {
  API,
  BASE_URL,
  ORIGIN,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { png } from '../support/images';
import { openDoc, openRt, until } from '../support/realtime';

// ADM-01~05 · AUTH-02 · AUTH-04(UI) · WS-02(관리자만 생성)
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 김세아(소유자)
let admin: Session; // 이관리(관리자)
test.beforeAll(async () => {
  owner = await loginApi('admin');
  admin = await loginApi('manager');
});
test.afterAll(async () => {
  await owner?.dispose();
  await admin?.dispose();
});

test.describe('ADM-01 멤버 관리', () => {
  test('ADM-01 멤버 목록(검색·역할·부서·마지막 접속), 관리자 지정은 소유자만, 일반 멤버는 404', async ({
    page,
  }) => {
    const list = (await admin.call('GET', `/admin/members?q=${encodeURIComponent('박민')}`)).body;
    expect(list.items.map((m: any) => m.name)).toContain('박민수');
    expect(list.departments).toEqual(expect.arrayContaining(['생산관리', '영업']));
    const m = await loginApi('choi.jiwon');
    expect([403, 404]).toContain((await m.call('GET', '/admin/members')).status);
    expect(
      (await admin.call('PATCH', `/admin/members/${uid('han.yuna')}`, { role: 'admin' })).status,
    ).toBe(403);
    expect(
      (await owner.call('PATCH', `/admin/members/${uid('han.yuna')}`, { role: 'admin' })).status,
    ).toBe(200);
    expect(
      (await owner.call('PATCH', `/admin/members/${uid('han.yuna')}`, { role: 'member' })).status,
    ).toBe(200);
    await m.dispose();
    await loginUi(page, 'manager', 'settings/admin');
    await expect(page.getByRole('main')).toContainText('박민수');
  });

  test('ADM-01 비활성화: 즉시 모든 세션·실시간·공동 편집 종료, 로그인 불가, 검색·멘션·공유 대상에서 빠짐, 만든 페이지는 남음', async () => {
    const victimH = 'kang.dongwook';
    const v = await loginApi(victimH);
    const ts = await createTeamspace(v, { name: `비활성 ${uniq()}` });
    const p = await createPage(v, { teamspaceId: ts.id }, `비활성자 페이지 ${uniq()}`);
    const rt = await openRt(v);
    const d = await openDoc(v, p.id);
    const t0 = Date.now();
    try {
      expect(
        (await admin.call('PATCH', `/admin/members/${uid(victimH)}`, { active: false })).status,
      ).toBe(200);
      await until(
        () => rt.closed !== null && (d.closed !== null || d.authFailed !== null),
        5_000,
        'cut',
      );
      test.info().annotations.push({
        type: 'metric',
        description: `비활성화 → 연결 종료 ${Date.now() - t0}ms`,
      });
      expect((await v.call('GET', '/bootstrap')).status).toBe(401);
      for (const path of ['/me', `/pages/${p.id}`, '/notifications', '/search/quick?q=a'])
        expect((await v.call('GET', path)).status, path).toBe(401);
      const r = await fetch(`${API}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ email: email(victimH), password: 'libro-dev-1234' }),
      });
      expect(r.status).toBe(401);
      expect((await v.call('POST', '/rt/tickets', {})).status).toBe(401);
      const other = await loginApi('jung.hyejin');
      expect(
        JSON.stringify(
          (await other.call('GET', `/mentions/suggest?q=${encodeURIComponent('강동')}`)).body.users,
        ),
      ).not.toContain('강동욱');
      expect(
        JSON.stringify((await other.call('GET', `/users?q=${encodeURIComponent('강동')}`)).body),
      ).not.toContain('강동욱');
      expect((await other.call('GET', `/pages/${p.id}`)).status).toBe(200);
      await other.dispose();
    } finally {
      await admin.call('PATCH', `/admin/members/${uid(victimH)}`, { active: true });
      d.destroy();
      await v.dispose();
    }
  });

  test('ADM-01 비활성 사용자의 개인 공간을 다른 사람에게 넘긴다(감사 로그)', async () => {
    const v = await loginApi('oh.sungmin');
    const priv = await createPage(v, { private: true }, `넘길 개인 ${uniq()}`);
    await admin.call('PATCH', `/admin/members/${uid('oh.sungmin')}`, { active: false });
    try {
      // 자기 자신에게는 넘기지 못한다(관리 분리) → 다른 사람(임준호)에게
      expect(
        (
          await admin.call('POST', `/admin/members/${uid('oh.sungmin')}/transfer-private`, {
            toUserId: uid('manager'),
          })
        ).status,
      ).toBe(403);
      const r = await admin.call('POST', `/admin/members/${uid('oh.sungmin')}/transfer-private`, {
        toUserId: uid('lim.junho'),
      });
      expect(r.status).toBe(200);
      expect(r.body.rootPageIds).toContain(priv.id);
      const lim = await loginApi('lim.junho');
      expect((await lim.call('GET', `/pages/${priv.id}`)).status).toBe(200);
      await lim.dispose();
      expect((await admin.call('GET', `/pages/${priv.id}`)).status).toBe(404); // 관리자도 개인 공간 내용은 못 본다
      expect(JSON.stringify((await admin.call('GET', '/admin/audit-logs?limit=50')).body)).toMatch(
        /transfer/i,
      );
    } finally {
      await admin.call('PATCH', `/admin/members/${uid('oh.sungmin')}`, { active: true });
      await v.dispose();
    }
  });
});

test.describe('ADM-02·03·04', () => {
  test('ADM-02 모든 팀스페이스(비공개 포함 — 이름·소유자·멤버 수), 내용은 자기 추가 후(감사), 소유자 지정·보관, 그룹 관리', async () => {
    const o = await loginApi('lim.junho');
    const closed = await createTeamspace(o, { name: `관리대상 ${uniq()}`, visibility: 'closed' });
    const p = await createPage(o, { teamspaceId: closed.id }, '비공개 내용');
    const list = (await admin.call('GET', `/admin/teamspaces?q=${encodeURIComponent(closed.name)}`))
      .body.items;
    expect(list[0]).toMatchObject({ id: closed.id, isMember: false });
    expect(list[0].owners.map((x: any) => x.name)).toContain('임준호');
    expect((await admin.call('GET', `/pages/${p.id}`)).status).toBe(404);
    expect(
      (await admin.call('POST', `/admin/teamspaces/${closed.id}/join-as-admin`)).status,
    ).toBeLessThan(300);
    expect((await admin.call('GET', `/pages/${p.id}`)).status).toBe(200);
    expect(JSON.stringify((await admin.call('GET', '/admin/audit-logs?limit=50')).body)).toMatch(
      /join/i,
    );
    expect(
      (
        await admin.call('PATCH', `/admin/teamspaces/${closed.id}`, {
          ownerUserId: uid('han.yuna'),
        })
      ).status,
    ).toBe(200);
    expect(
      (await admin.call('PATCH', `/admin/teamspaces/${closed.id}`, { archived: true })).status,
    ).toBe(200);
    const g = await admin.call('POST', '/groups', { name: `관리그룹 ${uniq()}` });
    const gid = g.body.id ?? g.body.group?.id;
    expect(
      (await admin.call('PATCH', `/groups/${gid}`, { name: `바뀐그룹 ${uniq()}` })).status,
    ).toBe(200);
    expect((await admin.call('DELETE', `/groups/${gid}`)).status).toBeLessThan(300);
    await o.dispose();
  });

  test('ADM-03 · WS-02 워크스페이스 설정: 팀스페이스 생성 "관리자만"·파일 상한·휴지통 기간(7~90)', async () => {
    const before = (await admin.call('GET', '/admin/workspace')).body;
    const m = await loginApi('seo.jihoo');
    try {
      expect(
        (
          await admin.call('PATCH', '/admin/workspace', {
            settings: { teamspaceCreation: 'admins' },
          })
        ).status,
      ).toBe(200);
      expect((await m.call('POST', '/teamspaces', { name: `막힘 ${uniq()}` })).status).toBe(403);
      expect(
        (await admin.call('POST', '/teamspaces', { name: `관리자생성 ${uniq()}` })).status,
      ).toBe(201);
      expect(
        (await admin.call('PATCH', '/admin/workspace', { settings: { trashDays: 5 } })).status,
      ).toBe(400);
      expect(
        (await admin.call('PATCH', '/admin/workspace', { settings: { trashDays: 91 } })).status,
      ).toBe(400);
      expect(
        (await admin.call('PATCH', '/admin/workspace', { settings: { maxFileMb: 1 } })).status,
      ).toBe(200);
      const ts = await createTeamspace(admin, { name: `파일상한 ${uniq()}` });
      const p = await createPage(admin, { teamspaceId: ts.id }, 'x');
      expect(
        (
          await admin.call('POST', '/files/uploads', {
            pageId: p.id,
            name: 'a.bin',
            size: 2 * 1024 * 1024,
            mime: 'application/octet-stream',
          })
        ).body.error?.code,
      ).toBe('FILE_TOO_LARGE');
      expect([403, 404]).toContain(
        (await m.call('PATCH', '/admin/workspace', { name: 'x' })).status,
      );
    } finally {
      await admin.call('PATCH', '/admin/workspace', {
        settings: {
          teamspaceCreation: before.settings?.teamspaceCreation ?? 'all',
          maxFileMb: before.settings?.maxFileMb ?? 100,
        },
      });
      await m.dispose();
    }
  });

  test('ADM-04 감사 로그: 기간·행위자·종류로 조회, CSV 내보내기, 수정·삭제 API 없음', async () => {
    const all = (await admin.call('GET', '/admin/audit-logs?limit=100')).body;
    expect(all.items.length).toBeGreaterThan(0);
    const one = all.items[0];
    const byActor = (
      await admin.call('GET', `/admin/audit-logs?actorId=${one.actor?.id ?? one.actorId}`)
    ).body.items;
    expect(
      byActor.every((x: any) => (x.actor?.id ?? x.actorId) === (one.actor?.id ?? one.actorId)),
    ).toBe(true);
    const from = new Date(Date.now() - 3600_000).toISOString();
    expect((await admin.call('GET', `/admin/audit-logs?from=${from}`)).status).toBe(200);
    const csv = await admin.call('GET', '/admin/audit-logs/export');
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toMatch(/csv/);
    for (const m of ['PATCH', 'DELETE', 'PUT'])
      expect((await admin.call(m, `/admin/audit-logs/${one.id}`, {})).status).toBe(404);
  });
});

test.describe('ADM-05 전송 보안 · 남용 방지', () => {
  test('ADM-05 쿠키 HttpOnly·SameSite, CSRF(Origin) 거부, 보안 헤더(CSP·nosniff·frame-ancestors)', async () => {
    const bad = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ email: email('admin'), password: 'libro-dev-1234' }),
    });
    expect(bad.status).toBe(403);
    const ok = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ email: email('admin'), password: 'libro-dev-1234' }),
    });
    const ck = ok.headers.get('set-cookie')!;
    expect(ck).toMatch(/HttpOnly/i);
    expect(ck).toMatch(/SameSite=(Lax|Strict)/i);
    const html = await fetch(BASE_URL);
    expect(html.headers.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    test.info().annotations.push({
      type: 'note',
      description: `HSTS(http 로컬): ${html.headers.get('strict-transport-security')}; Secure 쿠키는 LIBRO_COOKIE_SECURE=false(개발)`,
    });
  });

  test('ADM-05 Rate limit: 검색·업로드·접근 요청에 한도가 있다', async () => {
    const s = await loginApi('lim.junho');
    const got: Record<string, number> = {};
    for (const [name, fn] of [
      ['search', () => s.call('GET', '/search/quick?q=ab')],
      [
        'access',
        () =>
          s.call('POST', '/access-requests', { pageId: '00000000-0000-7000-8000-000000000000' }),
      ],
    ] as const) {
      for (let i = 0; i < 400; i++) {
        const r = await fn();
        if (r.status === 429) {
          got[name] = i + 1;
          break;
        }
      }
    }
    test
      .info()
      .annotations.push({ type: 'metric', description: `429 도달: ${JSON.stringify(got)}` });
    // QA6: 소진한 한도를 비운다(같은 분 안에 다음 스펙이 같은 사용자로 검색하면 429 — m3-perm-search SRCH 순서 의존)
    redisCli('DEL', `rl:search:${s.user.id}`);
    expect(Object.keys(got)).toEqual(expect.arrayContaining(['search', 'access']));
    await s.dispose();
  });
});

test.describe('AUTH-02 · AUTH-04', () => {
  test('AUTH-02 "Microsoft 계정으로 계속하기" → mock OIDC, 처음이면 계정 생성(entra_oid 저장), 같은 이메일 시드 계정은 연결', async ({
    page,
  }) => {
    const sub = `oid-${uniq()}`;
    const mail = `sso.${uniq()}@sae-a.test`;
    const doLogin = async (subject: string, claims: Record<string, unknown>) => {
      await page.context().clearCookies();
      await page.goto(`${BASE_URL}login`);
      await page.getByRole('button', { name: 'Microsoft 계정으로 계속하기' }).click();
      await page.locator('input[name=username]').fill(subject);
      await page.locator('textarea[name=claims]').fill(JSON.stringify(claims));
      await page.getByRole('button', { name: 'Sign-in' }).click();
      await page.getByRole('navigation', { name: '사이드바' }).waitFor({ timeout: 20_000 });
    };
    await doLogin(sub, { email: mail, name: 'SSO 새사람', oid: sub });
    expect(psql(`SELECT count(*) FROM users WHERE email='${mail}' AND entra_oid IS NOT NULL`)).toBe(
      '1',
    );
    // 이메일이 바뀌어도 같은 oid면 같은 계정
    await doLogin(sub, { email: `changed.${mail}`, name: 'SSO 새사람', oid: sub });
    expect(
      psql(
        `SELECT count(*) FROM users WHERE entra_oid IS NOT NULL AND (email='${mail}' OR email='changed.${mail}')`,
      ),
    ).toBe('1');
    // 시드 계정 연결
    // QA7: 같은 e2e DB로 다시 돌리면 시드 계정이 앞 실행의 oid에 이미 연결돼 있어 새 oid 연결이 (정상적으로) 거부된다 → 연결 상태를 비운다
    psql(
      `DELETE FROM auth_identities WHERE provider='mock-oidc' AND user_id=(SELECT id FROM users WHERE email='${email('han.yuna')}')`,
    );
    psql(`UPDATE users SET entra_oid = NULL WHERE email='${email('han.yuna')}'`);
    const seedSub = `oid-seed-${uniq()}`;
    await doLogin(seedSub, { email: email('han.yuna'), name: '한유나', oid: seedSub });
    await expect(page.getByRole('heading', { level: 1, name: /한유나님/ })).toBeVisible();
    expect(psql(`SELECT entra_oid IS NOT NULL FROM users WHERE email='${email('han.yuna')}'`)).toBe(
      't',
    );
  });

  test('AUTH-04 설정 화면에서 아바타를 바꾸고 없앤다', async ({ page }) => {
    await loginUi(page, 'yoon.seoyeon', 'settings');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '사진 바꾸기' }).click();
    await (
      await chooser
    ).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: await png(300, 200) });
    const img = page
      .getByRole('tabpanel', { name: '프로필' })
      .getByRole('img', { name: '윤서연' })
      .locator('img')
      .or(page.getByRole('tabpanel', { name: '프로필' }).locator('img'))
      .first();
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth).catch(() => 0), {
        timeout: 15_000,
      })
      .toBe(192);
    await page.getByRole('button', { name: '사진 없애기' }).click();
    await expect(page.getByRole('tabpanel', { name: '프로필' }).locator('img')).toHaveCount(0);
  });
});
