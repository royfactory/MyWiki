import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../../src/config.js';
import { createLogger } from '../../src/common/infra/logger.js';
import { createApiApp } from '../../src/roles/api.js';
import {
  clearRateLimits,
  client,
  login,
  ORIGIN,
  PROXIED,
  startHarness,
  type Harness,
} from './harness.js';

// AUTH-02 OIDC 로그인 (mock-oauth2-server = 개발 Mock, Entra는 provider=entra + tid 검사)

const TENANT = '11111111-1111-4111-8111-111111111111';
const claim = (clientId: string, claims: Record<string, unknown>) => ({
  requestParam: 'client_id',
  match: clientId,
  claims: { aud: [clientId], ...claims },
});
const MOCK_CONFIG = {
  interactiveLogin: false,
  tokenCallbacks: [
    {
      issuerId: 'default',
      tokenExpiry: 120,
      requestMappings: [
        claim('libro-new', { sub: 'mock-new-1', email: 'Newbie@sae-a.test', name: '새 사람' }),
        // 같은 sub, 다른 이메일 → 같은 사람 (식별은 oid)
        claim('libro-new-renamed', {
          sub: 'mock-new-1',
          email: 'renamed@sae-a.test',
          name: '새 사람',
        }),
        claim('libro-link', { sub: 'mock-park', email: 'park.minsu@sae-a.test', name: '박민수' }),
        claim('libro-deact', { sub: 'mock-oh', email: 'oh.sungmin@sae-a.test', name: '오성민' }),
        claim('libro-guest', {
          sub: 'mock-guest',
          email: 'guest.user@partner.test',
          name: '게스트',
          acct: 1,
        }),
        claim('libro-grp', {
          sub: 'mock-grp',
          email: 'grp.user@sae-a.test',
          name: '그룹 사용자',
          groups: ['GRP-A', 'grp-x'],
        }),
        claim('libro-link-nodev', {
          sub: 'mock-choi',
          email: 'choi.jiwon@sae-a.test',
          name: '최지원',
        }),
        claim('libro-entra', {
          sub: 'pairwise-sub',
          oid: '22222222-2222-4222-8222-222222222222',
          tid: TENANT,
          email: 'entra.user@sae-a.test',
          name: '엔트라',
        }),
        claim('libro-entra-badtid', {
          sub: 'pairwise-sub-2',
          oid: '33333333-3333-4333-8333-333333333333',
          tid: '99999999-9999-4999-8999-999999999999',
          email: 'other.tenant@sae-a.test',
          name: '다른 테넌트',
        }),
      ],
    },
  ],
};

let h: Harness;
let mock: StartedTestContainer;
let issuer: string;
const apps: NestFastifyApplication[] = [];

async function oidcApp(clientId: string, extra: Partial<Config> = {}) {
  const config: Config = {
    ...h.config,
    LIBRO_AUTH_OIDC_ISSUER: issuer,
    LIBRO_AUTH_OIDC_CLIENT_ID: clientId,
    LIBRO_AUTH_OIDC_CLIENT_SECRET: 'secret',
    LIBRO_AUTH_OIDC_PROVIDER: 'mock-oidc',
    ...extra,
  };
  const app = await createApiApp({
    config,
    connections: h.conn,
    version: 'test',
    logger: createLogger('api', 'silent'),
  });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return app.getHttpAdapter().getInstance();
}
type Fastify = Awaited<ReturnType<typeof oidcApp>>;

/** start → IdP(자동 로그인) → callback 까지. 마지막 302와 쿠키 */
async function flow(f: Fastify, returnTo = '/', prefix = '/') {
  const start = await f.inject({
    method: 'GET',
    url: `${prefix}api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`,
  });
  expect(start.statusCode).toBe(302);
  const stateCookie = start.cookies.find((c) => c.name === 'libro_oidc')!;
  const authorize = new URL(String(start.headers.location));
  const idp = await fetch(authorize, { redirect: 'manual' });
  expect(idp.status).toBe(302);
  const cb = new URL(idp.headers.get('location')!);
  const res = await f.inject({
    method: 'GET',
    url: `${cb.pathname}${cb.search}`,
    headers: { cookie: `libro_oidc=${stateCookie.value}` },
  });
  return { start, authorize, cb, stateCookie, res };
}

async function refreshWith(res: Awaited<ReturnType<typeof flow>>['res']) {
  const rt = res.cookies.find((c) => c.name === 'libro_rt');
  if (!rt) return null;
  const r = await client(h, undefined, { cookie: `libro_rt=${rt.value}`, origin: ORIGIN })(
    'POST',
    '/auth/refresh',
  );
  return r.status === 200 ? r.body : null;
}

beforeAll(async () => {
  [h, mock] = await Promise.all([
    startHarness(),
    new GenericContainer('ghcr.io/navikt/mock-oauth2-server:8.0.0')
      .withEnvironment({ SERVER_PORT: '8080', JSON_CONFIG: JSON.stringify(MOCK_CONFIG) })
      .withExposedPorts(8080)
      .withWaitStrategy(Wait.forHttp('/default/.well-known/openid-configuration', 8080))
      .start(),
  ]);
  issuer = `http://${mock.getHost()}:${mock.getMappedPort(8080)}/default`;
}, 240_000);
afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await mock?.stop();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

describe('AUTH-02 SSO 로그인 (OIDC)', () => {
  it('AUTH-02 GET /auth/config: OIDC가 켜졌을 때만 버튼(시작 주소, base path 포함)', async () => {
    const off = await client(h)('GET', '/auth/config');
    expect(off.status).toBe(200);
    expect(off.body).toEqual({
      devLogin: true,
      oidc: { enabled: false, provider: null, startUrl: null },
      workspace: { name: '세아상역', logoUrl: null },
    });
    expect((await client(h)('GET', '/auth/oidc/start')).status).toBe(404);
    const f = await oidcApp('libro-new');
    const on = await f.inject({ method: 'GET', url: `${PROXIED}api/v1/auth/config` });
    expect(on.json()).toMatchObject({
      devLogin: true,
      oidc: {
        enabled: true,
        provider: 'mock-oidc',
        startUrl: `${PROXIED}api/v1/auth/oidc/start`,
      },
    });
  });

  it('AUTH-02 start: PKCE(S256)·state·nonce, state는 Redis 5분 + 브라우저 쿠키', async () => {
    const f = await oidcApp('libro-new');
    const start = await f.inject({ method: 'GET', url: '/api/v1/auth/oidc/start' });
    const u = new URL(String(start.headers.location));
    expect(u.origin).toBe(new URL(issuer).origin);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('nonce')).toBeTruthy();
    expect(u.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/auth/oidc/callback`);
    const state = u.searchParams.get('state')!;
    const ttl = await h.conn.redis.ttl(`oidc:state:${state}`);
    expect(ttl).toBeGreaterThan(280);
    expect(ttl).toBeLessThanOrEqual(300);
    const c = start.cookies.find((x) => x.name === 'libro_oidc')!;
    expect(c).toMatchObject({ value: state, httpOnly: true, sameSite: 'Lax' });
    // Host를 위조해도 redirect_uri는 허용 origin만
    const forged = await f.inject({
      method: 'GET',
      url: '/api/v1/auth/oidc/start',
      headers: { host: 'evil.example' },
    });
    expect(new URL(String(forged.headers.location)).searchParams.get('redirect_uri')).toBe(
      `${ORIGIN}/api/v1/auth/oidc/callback`,
    );
  });

  it('AUTH-02 처음 로그인하면 계정을 만들고 entra_oid를 저장, 이후 식별은 이메일이 아니라 oid', async () => {
    const f = await oidcApp('libro-new');
    const { res } = await flow(f, '/p/abc?x=1');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/p/abc?x=1');
    const rt = res.cookies.find((c) => c.name === 'libro_rt')!;
    expect(rt).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api/v1/auth' });
    const s = await refreshWith(res);
    expect(s.user).toMatchObject({ email: 'newbie@sae-a.test', name: '새 사람', role: 'member' });
    const { rows } = await h.conn.pool.query(
      `SELECT u.entra_oid, i.provider, i.subject FROM users u JOIN auth_identities i ON i.user_id = u.id WHERE u.id = $1`,
      [s.user.id],
    );
    expect(rows).toEqual([
      { entra_oid: 'mock-new-1', provider: 'mock-oidc', subject: 'mock-new-1' },
    ]);
    // 이메일이 바뀌어도 같은 사람
    const f2 = await oidcApp('libro-new-renamed');
    const again = await refreshWith((await flow(f2)).res);
    expect(again.user.id).toBe(s.user.id);
  });

  it('AUTH-02 같은 이메일의 시드 계정이 있으면 entra_oid를 연결한다 (개발 환경)', async () => {
    const f = await oidcApp('libro-link');
    const s = await refreshWith((await flow(f)).res);
    const park = await login(h, 'park.minsu');
    expect(s.user.id).toBe(park.userId);
    const { rows } = await h.conn.pool.query('SELECT entra_oid FROM users WHERE id = $1', [
      park.userId,
    ]);
    expect(rows[0].entra_oid).toBe('mock-park');
    expect((await park.api('GET', '/admin/members')).status).toBe(403);
  });

  it('AUTH-02 Entra: oid로 식별하고 tid가 설정한 테넌트와 다르면 거절', async () => {
    const entra = { LIBRO_AUTH_OIDC_PROVIDER: 'entra', LIBRO_AUTH_OIDC_TENANT_ID: TENANT } as const;
    const good = await oidcApp('libro-entra', entra);
    const s = await refreshWith((await flow(good)).res);
    const { rows } = await h.conn.pool.query(
      `SELECT u.entra_oid, i.provider FROM users u JOIN auth_identities i ON i.user_id = u.id WHERE u.id = $1`,
      [s.user.id],
    );
    expect(rows[0]).toEqual({
      entra_oid: '22222222-2222-4222-8222-222222222222',
      provider: 'entra',
    });
    const bad = await oidcApp('libro-entra-badtid', entra);
    const r = await flow(bad);
    expect(r.res.headers.location).toBe('/login?sso_error=failed');
    expect(r.res.cookies.find((c) => c.name === 'libro_rt')).toBeUndefined();
    expect(
      (await h.conn.pool.query(`SELECT 1 FROM users WHERE email = 'other.tenant@sae-a.test'`)).rows,
    ).toEqual([]);
  });

  it('AUTH-02 state 재사용·쿠키 불일치·IdP 오류는 거절, open redirect 방지', async () => {
    const f = await oidcApp('libro-new');
    const first = await flow(f);
    expect(first.res.statusCode).toBe(302);
    // 같은 state·code 재사용
    const replay = await f.inject({
      method: 'GET',
      url: `${first.cb.pathname}${first.cb.search}`,
      headers: { cookie: `libro_oidc=${first.stateCookie.value}` },
    });
    expect(replay.headers.location).toBe('/login?sso_error=expired');
    // 쿠키 없는(다른 브라우저) 콜백 = 로그인 CSRF
    const start = await f.inject({ method: 'GET', url: '/api/v1/auth/oidc/start' });
    const idp = await fetch(String(start.headers.location), { redirect: 'manual' });
    const cb = new URL(idp.headers.get('location')!);
    const noCookie = await f.inject({ method: 'GET', url: `${cb.pathname}${cb.search}` });
    expect(noCookie.headers.location).toBe('/login?sso_error=failed');
    expect(noCookie.cookies.find((c) => c.name === 'libro_rt')).toBeUndefined();
    // IdP 오류
    const s2 = await f.inject({ method: 'GET', url: '/api/v1/auth/oidc/start' });
    const st = new URL(String(s2.headers.location)).searchParams.get('state')!;
    const err = await f.inject({
      method: 'GET',
      url: `/api/v1/auth/oidc/callback?state=${st}&error=access_denied`,
      headers: { cookie: `libro_oidc=${st}` },
    });
    expect(err.headers.location).toBe('/login?sso_error=failed');
    // returnTo가 밖으로 나가면 '/'
    for (const evil of ['//evil.example/x', 'https://evil.example', '/\\evil.example', '/login']) {
      const r = await flow(f, evil);
      expect(r.res.headers.location, evil).toBe('/');
    }
  });

  it('AUTH-02 비활성 사용자는 SSO로도 로그인할 수 없다 (ADM-01)', async () => {
    const owner = await login(h, 'admin');
    const oh = await login(h, 'oh.sungmin');
    expect(
      (await owner.api('PATCH', `/admin/members/${oh.userId}`, { active: false })).status,
    ).toBe(200);
    const f = await oidcApp('libro-deact');
    const r = await flow(f);
    expect(r.res.headers.location).toBe('/login?sso_error=deactivated');
    expect(r.res.cookies.find((c) => c.name === 'libro_rt')).toBeUndefined();
    await owner.api('PATCH', `/admin/members/${oh.userId}`, { active: true });
  });

  it('AUTH-02 · D-AUTH01 게스트 계정 거부, 허용 그룹이 있으면 그 구성원만 자동 가입', async () => {
    const guest = await flow(await oidcApp('libro-guest'));
    expect(guest.res.headers.location).toBe('/login?sso_error=not_allowed');
    expect(
      (await h.conn.pool.query(`SELECT 1 FROM users WHERE email = 'guest.user@partner.test'`)).rows,
    ).toEqual([]);
    const groups = { LIBRO_AUTH_OIDC_ALLOWED_GROUPS: ['grp-a'] };
    const none = await flow(await oidcApp('libro-new', groups));
    expect(none.res.headers.location).toBe('/login?sso_error=not_allowed');
    const ok = await flow(await oidcApp('libro-grp', groups));
    expect(ok.res.headers.location).toBe('/');
    expect((await refreshWith(ok.res)).user.email).toBe('grp.user@sae-a.test');
  });

  it('AUTH-02 보안 낮음 10: 이메일로 시드 계정에 연결하는 것은 LIBRO_DEV_LOGIN=true일 때만', async () => {
    const f = await oidcApp('libro-link-nodev', { LIBRO_DEV_LOGIN: false });
    const r = await flow(f);
    expect(r.res.headers.location).toBe('/login?sso_error=conflict');
    const { rows } = await h.conn.pool.query(
      `SELECT entra_oid FROM users WHERE email = 'choi.jiwon@sae-a.test'`,
    );
    expect(rows[0].entra_oid).toBeNull();
  });

  it('AUTH-02 · UX-08 base path 아래에서도 redirect_uri·쿠키 Path·돌아갈 주소에 base path', async () => {
    const f = await oidcApp('libro-link');
    const r = await flow(f, '/home', PROXIED);
    expect(r.authorize.searchParams.get('redirect_uri')).toBe(
      `${ORIGIN}${PROXIED}api/v1/auth/oidc/callback`,
    );
    expect(r.res.headers.location).toBe(`${PROXIED}home`);
    expect(r.res.cookies.find((c) => c.name === 'libro_rt')!.path).toBe(`${PROXIED}api/v1/auth`);
  });
});
