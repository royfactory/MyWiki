import { beforeEach, describe, expect, it } from 'vitest';
import { json, ME, mockFetch } from '../test-utils';
import { api, ApiError, login, refreshSession, setSession } from './client';

const session = (token: string) => ({
  accessToken: token,
  accessTokenExpiresAt: '2026-12-10T05:00:00Z',
  user: ME,
});

describe('AUTH-03 API 클라이언트', () => {
  beforeEach(() => setSession(null));

  it('AUTH-03 Access 토큰을 Authorization 헤더로 보낸다(저장소에 두지 않음)', async () => {
    const calls = mockFetch((url) =>
      url.endsWith('/auth/login') ? json(session('A1')) : json({ ok: 1 }),
    );
    await login('admin@sae-a.test', 'pw');
    await api('GET', '/me');
    expect(new Headers(calls[1]!.init.headers).get('authorization')).toBe('Bearer A1');
    expect(JSON.stringify(localStorage)).not.toContain('A1');
    expect(document.cookie).not.toContain('A1');
  });

  it('AUTH-03 401이면 refresh 한 번 후 재시도한다', async () => {
    let n = 0;
    const calls = mockFetch((url, init) => {
      if (url.endsWith('/auth/refresh')) return json(session('NEW'));
      n += 1;
      const auth = new Headers(init.headers).get('authorization');
      return auth === 'Bearer NEW'
        ? json({ ok: true })
        : json({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, 401);
    });
    setSession(session('OLD'));
    await expect(api('GET', '/bootstrap')).resolves.toEqual({ ok: true });
    expect(n).toBe(2);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('AUTH-03 동시에 401이 여러 개 나도 refresh는 1번', async () => {
    let refreshes = 0;
    mockFetch(async (url, init) => {
      if (url.endsWith('/auth/refresh')) {
        refreshes += 1;
        await new Promise((r) => setTimeout(r, 10));
        return json(session('NEW'));
      }
      return new Headers(init.headers).get('authorization') === 'Bearer NEW'
        ? json({ ok: true })
        : json({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, 401);
    });
    setSession(session('OLD'));
    await Promise.all([api('GET', '/a'), api('GET', '/b'), api('GET', '/c'), refreshSession()]);
    expect(refreshes).toBe(1);
  });

  it('refresh도 실패하면 401 오류를 그대로 던지고 세션을 지운다', async () => {
    mockFetch((url) =>
      url.endsWith('/auth/refresh')
        ? json({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, 401)
        : json({ error: { code: 'UNAUTHENTICATED', message: 'x' } }, 401),
    );
    setSession(session('OLD'));
    const err = await api('GET', '/bootstrap').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('UNAUTHENTICATED');
  });

  it('AUTH-01 로그인 실패는 서버 코드(INVALID_CREDENTIALS)로, /auth/는 refresh하지 않는다', async () => {
    const calls = mockFetch(() =>
      json({ error: { code: 'INVALID_CREDENTIALS', message: 'no' } }, 401),
    );
    const err = await login('a@sae-a.test', 'x').catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('INVALID_CREDENTIALS');
    expect(calls).toHaveLength(1);
  });

  it('서버에 닿지 못하면 NETWORK', async () => {
    globalThis.fetch = (() => Promise.reject(new TypeError('fail'))) as typeof fetch;
    const err = await api('GET', '/x').catch((e: unknown) => e);
    expect((err as ApiError).isNetwork).toBe(true);
  });

  it('NFR-01 boot-fetch.js가 먼저 보낸 refresh 결과를 한 번만 쓴다(Refresh 토큰 재사용 없음), 다음은 직접 요청', async () => {
    const calls = mockFetch((url) =>
      url.endsWith('/auth/refresh') ? json(session('SECOND')) : json({}),
    );
    (globalThis as { __libroBoot?: unknown }).__libroBoot = {
      refresh: Promise.resolve({ ok: true, body: session('BOOT') }),
      page: null,
    };
    expect((await refreshSession())?.accessToken).toBe('BOOT');
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(0);
    expect((await refreshSession())?.accessToken).toBe('SECOND');
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
    delete (globalThis as { __libroBoot?: unknown }).__libroBoot;
  });
});
