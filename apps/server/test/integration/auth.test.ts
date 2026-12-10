import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../../src/roles/api.js';
import { createLogger } from '../../src/common/infra/logger.js';
import {
  clearRateLimits,
  client,
  connectRt,
  login,
  openDoc,
  ORIGIN,
  pageId,
  PASSWORD,
  startHarness,
  until,
  type Harness,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const anon = () => client(h, undefined, { origin: ORIGIN });

describe('AUTH-01 더미 계정 로그인', () => {
  it('AUTH-01 이메일·비밀번호로 로그인하면 Access 토큰과 HttpOnly Refresh 쿠키(Path={base}api/v1/auth)를 준다', async () => {
    const r = await anon()('POST', '/auth/login', {
      email: 'ADMIN@sae-a.test',
      password: PASSWORD,
    });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ email: 'admin@sae-a.test', name: '김세아', role: 'owner' });
    expect(typeof r.body.accessToken).toBe('string');
    const c = r.cookies.find((x) => x.name === 'libro_rt')!;
    expect(c).toMatchObject({ path: '/api/v1/auth', httpOnly: true, sameSite: 'Lax' });
    expect(JSON.stringify(r.body)).not.toContain(c.value);
  });

  it('AUTH-01 UX-08 base path가 붙은 경로로도 로그인되고 쿠키 Path에 접두사가 붙는다', async () => {
    const r = await anon()('POST', '/code/ports/5280/api/v1/auth/login', {
      email: 'manager@sae-a.test',
      password: PASSWORD,
    });
    expect(r.status).toBe(200);
    expect(r.cookies.find((x) => x.name === 'libro_rt')!.path).toBe('/code/ports/5280/api/v1/auth');
  });

  it('AUTH-01 틀린 비밀번호와 없는 이메일은 같은 오류를 준다', async () => {
    const a = await anon()('POST', '/auth/login', { email: 'admin@sae-a.test', password: 'wrong' });
    const b = await anon()('POST', '/auth/login', {
      email: 'nobody@sae-a.test',
      password: 'wrong',
    });
    expect(a.status).toBe(401);
    expect(a.body).toEqual(b.body);
    expect(a.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('AUTH-01 같은 이메일로 5회 연속 실패하면 15분간 막는다(맞는 비밀번호도)', async () => {
    for (let i = 0; i < 5; i++)
      expect(
        (await anon()('POST', '/auth/login', { email: 'han.yuna@sae-a.test', password: 'x' }))
          .status,
      ).toBe(401);
    const locked = await anon()('POST', '/auth/login', {
      email: 'han.yuna@sae-a.test',
      password: PASSWORD,
    });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(800);
    // 다른 계정은 영향 없음
    expect(
      (await anon()('POST', '/auth/login', { email: 'kwon.nari@sae-a.test', password: PASSWORD }))
        .status,
    ).toBe(200);
  });

  it('AUTH-01 IP 단위 Rate limit (분당 30회)', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++)
      last = (await anon()('POST', '/auth/login', { email: `x${i}@sae-a.test`, password: 'x' }))
        .status;
    expect(last).toBe(429);
  });

  it('AUTH-01 LIBRO_DEV_LOGIN=false면 로그인 경로가 없다(404)', async () => {
    const app = await createApiApp({
      config: { ...h.config, LIBRO_DEV_LOGIN: false },
      connections: h.conn,
      version: 't',
      logger: createLogger('api', 'silent'),
    });
    await app.init();
    const r = await app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: ORIGIN },
        payload: { email: 'admin@sae-a.test', password: PASSWORD },
      });
    expect(r.statusCode).toBe(404);
    await app.close();
  });

  it('ADM-05 다른 출처(Origin)의 로그인·갱신 요청은 거절한다 (CSRF)', async () => {
    const r = await client(h, undefined, { origin: 'https://evil.example' })(
      'POST',
      '/auth/login',
      {
        email: 'admin@sae-a.test',
        password: PASSWORD,
      },
    );
    expect(r.status).toBe(403);
  });
});

describe('AUTH-03 세션', () => {
  const refresh = (cookie: string) =>
    client(h, undefined, { origin: ORIGIN, cookie })('POST', '/auth/refresh');

  it('AUTH-03 Access 토큰 15분, Refresh는 쓸 때마다 새로 발급(rotation)', async () => {
    const s = await login(h, 'park.minsu');
    const me = await s.api('GET', '/me');
    expect(me.status).toBe(200);
    const r = await refresh(s.refreshCookie);
    expect(r.status).toBe(200);
    const next = r.cookies.find((c) => c.name === 'libro_rt')!;
    expect(`libro_rt=${next.value}`).not.toBe(s.refreshCookie);
    const ttl = (new Date(r.body.accessTokenExpiresAt).getTime() - Date.now()) / 60_000;
    expect(ttl).toBeGreaterThan(14);
    expect(ttl).toBeLessThanOrEqual(15);
    expect(next).toMatchObject({ httpOnly: true });
  });

  it('AUTH-03 이미 교체된 Refresh를 다시 쓰면(재사용) 그 계열 전체를 만료한다', async () => {
    const s = await login(h, 'choi.jiwon');
    const r1 = await refresh(s.refreshCookie);
    const newer = `libro_rt=${r1.cookies.find((c) => c.name === 'libro_rt')!.value}`;
    // 여러 탭 유예(30초)를 지난 것으로 만든다
    await h.conn.pool.query(
      `UPDATE sessions SET rotated_at = now() - interval '1 minute' WHERE user_id = $1`,
      [s.userId],
    );
    const reuse = await refresh(s.refreshCookie);
    expect(reuse.status).toBe(401);
    expect((await refresh(newer)).status).toBe(401);
    expect((await s.api('GET', '/me')).status).toBe(401);
    const { rows } = await h.conn.pool.query(
      `SELECT revoked_reason FROM sessions WHERE user_id = $1`,
      [s.userId],
    );
    expect(rows.map((r) => r.revoked_reason)).toEqual(['reuse_detected']);
  });

  it('AUTH-03 직전 토큰은 30초 안에는 다시 받아 준다(여러 탭 동시 갱신)', async () => {
    const s = await login(h, 'seo.jihoo');
    expect((await refresh(s.refreshCookie)).status).toBe(200);
    const again = await refresh(s.refreshCookie);
    expect(again.status).toBe(200);
    expect(again.cookies.find((c) => c.name === 'libro_rt')).toBeUndefined();
  });

  it('AUTH-03 로그아웃은 현재 기기만, 기기 목록에서 개별·전체 로그아웃', async () => {
    const a = await login(h, 'kang.dongwook');
    const b = await login(h, 'kang.dongwook');
    const c = await login(h, 'kang.dongwook');
    const list = await a.api('GET', '/me/sessions');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(3);
    expect(list.body.items.filter((x: any) => x.current)).toHaveLength(1);
    // 로그아웃: a만
    const out = await a.api('POST', '/auth/logout');
    expect(out.status).toBe(204);
    expect(out.cookies.find((x) => x.name === 'libro_rt')?.value).toBe('');
    expect((await a.api('GET', '/me')).status).toBe(401);
    expect((await b.api('GET', '/me')).status).toBe(200);
    // 개별: b에서 c를 끊는다
    const items = (await b.api('GET', '/me/sessions')).body.items;
    const cId = items.find((x: any) => !x.current).id;
    expect((await b.api('DELETE', `/me/sessions/${cId}`)).status).toBe(204);
    expect((await c.api('GET', '/me')).status).toBe(401);
    // 남의 세션 ID는 404
    const other = await login(h, 'yoon.seoyeon');
    const otherId = (await other.api('GET', '/me/sessions')).body.items[0].id;
    expect((await b.api('DELETE', `/me/sessions/${otherId}`)).status).toBe(404);
    // 전체: 현재 기기 빼고
    const d = await login(h, 'kang.dongwook');
    const all = await b.api('DELETE', '/me/sessions');
    expect(all.body.revoked).toBe(1);
    expect((await d.api('GET', '/me')).status).toBe(401);
    expect((await b.api('GET', '/me')).status).toBe(200);
  });

  it('AUTH-03 세션이 끝나면 그 기기의 실시간·공동 편집 연결이 즉시 끊긴다', async () => {
    const s = await login(h, 'jung.hyejin');
    const rt = await connectRt(h, s);
    await rt.waitFor((f) => f.t === 'ready');
    const pid = await pageId(h, '바이어 목록');
    const d = await openDoc(h, s, pid);
    const started = Date.now();
    expect((await s.api('POST', '/auth/logout')).status).toBe(204);
    expect(await rt.closed).toBe(4001);
    // collab: 문서 연결이 서버에서 닫힌다
    await until(() => !d.provider.isAuthenticated || d.closeReason !== null, 5_000, 'collab close');
    expect(Date.now() - started).toBeLessThan(5_000);
    d.destroy();
  });

  it('AUTH-04 GET /me는 이름·부서·직함·언어·시간대를 준다', async () => {
    const s = await login(h, 'lim.junho');
    const r = await s.api('GET', '/me');
    expect(r.body).toMatchObject({
      name: '임준호',
      department: 'IT',
      title: '팀장',
      timezone: 'Asia/Seoul',
      role: 'member',
    });
  });
});

describe('04 §9.3 부트스트랩', () => {
  it('WS-02 공개 팀스페이스 3개 + 멤버인 비공개, 비멤버에게 비공개는 안 보인다', async () => {
    const it = await login(h, 'lim.junho');
    const sales = await login(h, 'kang.dongwook');
    const a = (await it.api('GET', '/bootstrap')).body;
    const b = (await sales.api('GET', '/bootstrap')).body;
    expect(a.teamspaces.map((t: any) => t.name).sort()).toEqual(
      ['IT 보안', '경영지원', '생산관리', '영업'].sort(),
    );
    expect(b.teamspaces.map((t: any) => t.name)).not.toContain('IT 보안');
    expect(a.teamspaces.find((t: any) => t.name === 'IT 보안').myRole).toBe('owner');
    expect(b.teamspaces.find((t: any) => t.name === '영업').myRole).toBe('member');
    expect(b.teamspaces.find((t: any) => t.name === '생산관리').myRole).toBeNull();
    expect(a.workspace).toMatchObject({ name: '세아상역', slug: 'sae-a' });
    expect(typeof a.eventCursor).toBe('number');
  });
  it('PAGE-07 즐겨찾기는 볼 수 있는 페이지만', async () => {
    const admin = await login(h, 'admin');
    const r = (await admin.api('GET', '/bootstrap')).body;
    expect(r.favorites.map((f: any) => f.title)).toEqual(['회사 규정', '주간 회의록']);
  });
});
