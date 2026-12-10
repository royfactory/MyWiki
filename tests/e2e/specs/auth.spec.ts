import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  API,
  BASE_URL,
  ORIGIN,
  PASSWORD,
  createPage,
  email,
  loginApi,
  loginUi,
  teamspaceByName,
  uniq,
} from '../support/api';
import { expect, psql, redisCli, resetLoginIpLimit, test } from '../support/fixtures';
import { gif, png, s3Get, sharp } from '../support/images';
import { openDoc, openRt, until } from '../support/realtime';

// AUTH-01 · AUTH-03 · AUTH-04 (기반 + M1)

const loginRaw = (em: string, password: string, extra: Record<string, string> = {}) =>
  fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...extra },
    body: JSON.stringify({ email: em, password }),
  });
const cookieOf = (r: Response) =>
  /libro_rt=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? null;
const refreshRaw = (rt: string) =>
  fetch(`${API}/auth/refresh`, {
    method: 'POST',
    headers: { origin: ORIGIN, cookie: `libro_rt=${rt}` },
  });
const emailKey = (e: string) => `rl:login-email:${createHash('sha256').update(e).digest('hex')}`;

test.describe('AUTH-01 더미 계정 로그인', () => {
  test('AUTH-01 틀린 비밀번호와 없는 계정이 같은 오류를 보여 준다(UI·API)', async ({ page }) => {
    const victim = email('seo.jihoo');
    const a = await loginRaw(victim, 'wrong-password');
    const b = await loginRaw(`nobody-${uniq()}@sae-a.test`, 'wrong-password');
    expect(a.status).toBe(b.status);
    const ja = await a.json();
    const jb = await b.json();
    expect(ja.error.code).toBe('INVALID_CREDENTIALS');
    expect(jb).toEqual(ja);

    await page.goto(`${BASE_URL}login`);
    await page.getByLabel('이메일').fill(victim);
    await page.getByLabel('비밀번호').fill('wrong-password');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    const msg = await page.getByRole('alert').filter({ hasText: '올바르지' }).textContent();
    await page.getByLabel('이메일').fill(`ghost-${uniq()}@sae-a.test`);
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: '올바르지' })).toHaveText(msg!);
    expect(msg).toBe('이메일 또는 비밀번호가 올바르지 않습니다.');
    redisCli('DEL', emailKey(victim));
  });

  test('AUTH-01 같은 이메일 5회 연속 실패 → 맞는 비밀번호도 15분 잠금', async () => {
    const victim = email('oh.sungmin');
    redisCli('DEL', emailKey(victim));
    try {
      for (let i = 0; i < 5; i++) expect((await loginRaw(victim, `bad-${i}`)).status).toBe(401);
      const locked = await loginRaw(victim, PASSWORD);
      const body = await locked.json();
      expect(body.error.code).toBe('ACCOUNT_LOCKED');
      const retry = Number(locked.headers.get('retry-after'));
      expect(retry).toBeGreaterThan(14 * 60);
      expect(retry).toBeLessThanOrEqual(15 * 60);
      // 다른 계정은 영향 없음
      expect((await loginRaw(email('han.yuna'), PASSWORD)).status).toBe(200);
    } finally {
      redisCli('DEL', emailKey(victim));
    }
    expect((await loginRaw(victim, PASSWORD)).status).toBe(200);
  });

  test('AUTH-01 IP 단위 Rate limit(분당 30)이 이메일 잠금과 따로 동작한다', async () => {
    resetLoginIpLimit();
    const codes: string[] = [];
    for (let i = 0; i < 32; i++) {
      const r = await loginRaw(`ip-${uniq()}@sae-a.test`, 'x');
      codes.push((await r.json()).error?.code ?? String(r.status));
    }
    expect(codes.slice(0, 30).every((c) => c === 'INVALID_CREDENTIALS')).toBe(true);
    expect(codes.slice(30)).toEqual(['RATE_LIMITED', 'RATE_LIMITED']);
    resetLoginIpLimit();
  });

  test('AUTH-01 LIBRO_DEV_LOGIN=false면 로그인 404, 운영(NODE_ENV=production)에서 켜면 기동 거부', async () => {
    test.setTimeout(60_000);
    const serverDir = fileURLToPath(new URL('../../../apps/server/', import.meta.url));
    // (1) 꺼진 상태: 별도 포트 4320에 api를 하나 더 띄워 확인하고 내린다
    const off = spawn(process.execPath, ['dist/main.js', '--role=api'], {
      cwd: serverDir,
      env: {
        ...process.env,
        LIBRO_DEV_LOGIN: 'false',
        LIBRO_API_PORT: '4320',
        LIBRO_LOG_LEVEL: 'error',
      },
      stdio: 'ignore',
    });
    try {
      await until(
        async () => {
          try {
            return (await fetch('http://127.0.0.1:4320/api/v1/healthz')).ok;
          } catch {
            return false;
          }
        },
        30_000,
        'api 4320',
      );
      const r = await fetch('http://127.0.0.1:4320/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ email: email('admin'), password: PASSWORD }),
      });
      expect(r.status).toBe(404);
    } finally {
      off.kill('SIGTERM');
    }
    // (2) 운영 + 켬 → 비정상 종료, 사유에 LIBRO_DEV_LOGIN
    const prod = spawn(process.execPath, ['dist/main.js', '--role=api'], {
      cwd: serverDir,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        LIBRO_DEV_LOGIN: 'true',
        LIBRO_API_PORT: '4321',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    prod.stdout.on('data', (d) => (out += d));
    prod.stderr.on('data', (d) => (out += d));
    const code = await new Promise<number | null>((res) => {
      const t = setTimeout(() => {
        prod.kill('SIGKILL');
        res(null);
      }, 20_000);
      prod.on('exit', (c) => {
        clearTimeout(t);
        res(c);
      });
    });
    expect(code).not.toBe(0);
    expect(code).not.toBeNull();
    expect(out).toContain('LIBRO_DEV_LOGIN');
  });

  test('AUTH-01 로그인 후 마지막으로 보던 페이지로, 기록이 없으면 홈으로 간다', async ({
    page,
  }) => {
    await loginUi(page, 'choi.jiwon');
    await expect(
      page.getByRole('heading', { level: 1, name: /최지원님, 안녕하세요/ }),
    ).toBeVisible();
    const s = await loginApi('choi.jiwon');
    const ts = await teamspaceByName(s, '생산관리');
    const p = await createPage(s, { teamspaceId: ts.id }, `마지막 위치 ${uniq()}`);
    await page.goto(`${BASE_URL}p/${p.id}`);
    await expect(page.getByRole('textbox', { name: '페이지 제목' })).toHaveText(p.title);
    await page.getByRole('button', { name: '워크스페이스 메뉴' }).click();
    await page.getByRole('menuitem', { name: '로그아웃' }).click();
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    await page.getByLabel('이메일').fill(email('choi.jiwon'));
    await page.getByLabel('비밀번호').fill(PASSWORD);
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${p.id}$`));
    await s.dispose();
  });
});

test.describe('AUTH-03 세션', () => {
  test('AUTH-03 Access 15분 · Refresh 30일 · 사용 때마다 새로 발급 · 재사용 감지 시 계열 전체 만료', async () => {
    const r0 = await loginRaw(email('kwon.nari'), PASSWORD);
    expect(r0.status).toBe(200);
    const j0 = await r0.json();
    const ttl = new Date(j0.accessTokenExpiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000 + 5_000);
    expect(r0.headers.get('set-cookie')).toMatch(/Max-Age=2592000/);
    expect(r0.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    const t0 = cookieOf(r0)!;
    const r1 = await refreshRaw(t0);
    expect(r1.status).toBe(200);
    const t1 = cookieOf(r1)!;
    expect(t1).not.toBe(t0);
    const r2 = await refreshRaw(t1);
    const t2 = cookieOf(r2)!;
    expect(t2).not.toBe(t1);
    // 두 단계 전 토큰(t0) 재사용 → 감지 → 최신 토큰(t2)까지 만료
    expect((await refreshRaw(t0)).status).toBe(401);
    expect((await refreshRaw(t2)).status).toBe(401);
  });

  test('AUTH-03 로그아웃은 현재 기기만 끊는다', async () => {
    const a = await loginRaw(email('kwon.nari'), PASSWORD);
    const b = await loginRaw(email('kwon.nari'), PASSWORD);
    const ta = (await a.json()).accessToken;
    const ra = cookieOf(a)!;
    const rb = cookieOf(b)!;
    const out = await fetch(`${API}/auth/logout`, {
      method: 'POST',
      headers: { origin: ORIGIN, authorization: `Bearer ${ta}`, cookie: `libro_rt=${ra}` },
    });
    expect(out.status).toBe(204);
    expect((await refreshRaw(ra)).status).toBe(401);
    expect((await refreshRaw(rb)).status).toBe(200);
  });

  test('AUTH-03 새로 고쳐도 로그인 유지, UI 로그아웃 후에는 로그인 화면', async ({ page }) => {
    await loginUi(page, 'kang.dongwook');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: /강동욱님/ })).toBeVisible();
    await page.getByRole('button', { name: '워크스페이스 메뉴' }).click();
    await page.getByRole('menuitem', { name: '로그아웃' }).click();
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
  });

  test('AUTH-03 설정 > 보안: 기기 목록, 개별 로그아웃, 다른 기기 모두 로그아웃', async ({
    page,
  }) => {
    const other1 = await loginRaw(email('yoon.seoyeon'), PASSWORD, {
      'user-agent': 'QA-Device-One',
    });
    const other2 = await loginRaw(email('yoon.seoyeon'), PASSWORD, {
      'user-agent': 'QA-Device-Two',
    });
    const rt1 = cookieOf(other1)!;
    const rt2 = cookieOf(other2)!;
    await loginUi(page, 'yoon.seoyeon', 'settings');
    await page.getByRole('tab', { name: '보안' }).click();
    const panel = page.getByRole('tabpanel', { name: '보안' });
    await expect(panel.getByText('이 기기')).toBeVisible();
    const row1 = panel.getByRole('listitem').filter({ hasText: 'QA-Device-One' }).first();
    await expect(row1).toBeVisible();
    await row1.getByRole('button', { name: '로그아웃' }).click();
    await expect(panel.getByRole('listitem').filter({ hasText: 'QA-Device-One' })).toHaveCount(0);
    expect((await refreshRaw(rt1)).status).toBe(401);
    await panel.getByRole('button', { name: '다른 기기 모두 로그아웃' }).click();
    await expect(page.getByText(/기기 \d+개를 로그아웃했습니다/)).toBeVisible();
    expect((await refreshRaw(rt2)).status).toBe(401);
    // 현재 기기는 남는다
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: '설정' })).toBeVisible();
  });

  test('AUTH-03 세션이 끊기면 그 기기의 실시간·공동 편집 연결도 즉시 끊긴다', async () => {
    const victim = await loginApi('lim.junho');
    const ctl = await loginApi('lim.junho');
    const ts = await teamspaceByName(victim, 'IT 보안');
    const p = await createPage(victim, { teamspaceId: ts.id }, `세션 끊김 ${uniq()}`);
    const rt = await openRt(victim);
    const doc = await openDoc(victim, p.id);
    const sessions = (await ctl.call('GET', '/me/sessions')).body.items;
    // victim 세션 = ctl이 아닌 가장 최근 세션 중 current=false
    const mine = (await victim.call('GET', '/me/sessions')).body.items.find((x: any) => x.current);
    expect(sessions.some((x: any) => x.id === mine.id)).toBe(true);
    const t0 = Date.now();
    expect((await ctl.call('DELETE', `/me/sessions/${mine.id}`)).status).toBe(204);
    await until(() => rt.closed !== null, 5_000, 'rt closed');
    expect(rt.closed!.code).toBe(4001);
    await until(
      () => doc.closed !== null || (doc.provider as any).status !== 'connected',
      5_000,
      'collab closed',
    );
    const elapsed = Date.now() - t0;
    test.info().annotations.push({ type: 'metric', description: `revoke→disconnect ${elapsed}ms` });
    expect(elapsed).toBeLessThan(5_000);
    // 이 기기의 Access 토큰도 더 쓰지 못한다
    expect((await victim.call('GET', '/me')).status).toBe(401);
    doc.destroy();
    await victim.dispose();
    await ctl.dispose();
  });
});

test.describe('AUTH-04 프로필', () => {
  test('AUTH-04 이름·부서·직함·아바타·언어·시간대를 보고, 이름·부서·직함은 바꿀 수 없다', async ({
    page,
  }) => {
    const s = await loginApi('han.yuna');
    const before = (await s.call('GET', '/me')).body;
    const bad = await s.call('PATCH', '/me', {
      name: '바뀐이름',
      department: '해킹',
      title: '사장',
    });
    expect(bad.status).toBe(400);
    const after = (await s.call('GET', '/me')).body;
    expect([after.name, after.department, after.title]).toEqual([
      before.name,
      before.department,
      before.title,
    ]);

    await loginUi(page, 'han.yuna', 'settings');
    const panel = page.getByRole('tabpanel', { name: '프로필' });
    for (const v of ['한유나', 'IT', '선임', 'han.yuna@sae-a.test'])
      await expect(panel.getByRole('definition').filter({ hasText: v }).first()).toBeVisible();
    await expect(panel.getByRole('textbox')).toHaveCount(0); // 이름·부서·직함 입력란 없음
    await panel.getByRole('combobox', { name: '시간대' }).selectOption('Asia/Ho_Chi_Minh');
    await expect
      .poll(async () => (await s.call('GET', '/me')).body.timezone)
      .toBe('Asia/Ho_Chi_Minh');
    await panel.getByRole('combobox', { name: '언어' }).selectOption('en');
    await expect.poll(async () => (await s.call('GET', '/me')).body.locale).toBe('en');
    // 언어를 바꾸면 화면이 영어로 바뀐다(앱이 다시 불러올 수 있음)
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: /time ?zone/i })).toHaveValue(
      'Asia/Ho_Chi_Minh',
    );
    // 되돌리기
    await s.call('PATCH', '/me', { locale: 'ko', timezone: 'Asia/Seoul' });
    await s.dispose();
  });

  test('AUTH-04 아바타: JPG/PNG/WebP 5MB 이하만, 정사각형 32/72/192px로 만든다', async () => {
    const s = await loginApi('choi.jiwon');
    const put = (buf: Buffer, type: string) =>
      s.ctx.fetch(`${API}/me/avatar`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${s.token}`, 'content-type': type },
        data: buf,
      });
    const ok = await put(await png(300, 180), 'image/png');
    expect(ok.status()).toBe(200);
    const me = await ok.json();
    expect(me.avatarUrl).toBeTruthy();
    // 공개 URL(192px, 서명) → 302 → 스토리지
    const r = await fetch(new URL(me.avatarUrl, BASE_URL), { redirect: 'follow' });
    expect(r.status).toBe(200);
    const m192 = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect([m192.width, m192.height]).toEqual([192, 192]);
    // 서명은 크기까지 묶는다: size만 바꾼 URL은 404
    const forged = new URL(me.avatarUrl, BASE_URL);
    forged.searchParams.set('size', '32');
    expect((await fetch(forged, { redirect: 'manual' })).status).toBe(404);
    // 32/72/192 파생 파일(정사각형 webp)이 스토리지에 있다
    const key = psql(`SELECT avatar_key FROM users WHERE email='${email('choi.jiwon')}'`);
    for (const size of [32, 72, 192]) {
      const m = await sharp(await s3Get(`${key}/${size}.webp`)).metadata();
      expect([m.format, m.width, m.height], `size ${size}`).toEqual(['webp', size, size]);
    }
    expect((await put(await gif(), 'image/gif')).status()).toBeGreaterThanOrEqual(400);
    const big = Buffer.concat([await png(10, 10), Buffer.alloc(5 * 1024 * 1024 + 10)]);
    // 크기 한도는 api 자체(4300)에서 확인한다. 프록시 경유 응답 코드는 UX-08 테스트가 따로 본다(502로 바뀌는 문제)
    const tooBig = await s.ctx.fetch(
      `http://127.0.0.1:${process.env.LIBRO_API_PORT ?? 4300}/api/v1/me/avatar`,
      {
        method: 'PUT',
        headers: { authorization: `Bearer ${s.token}`, 'content-type': 'image/png' },
        data: big,
      },
    );
    expect(tooBig.status()).toBe(413);
    await s.dispose();
  });
});
