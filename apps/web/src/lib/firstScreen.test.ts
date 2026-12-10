import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { setSession } from '../api/client';
import { qk } from '../api/keys';
import { json, ME, mockFetch } from '../test-utils';
import { pageIdFromLocation, startFirstScreen } from './firstScreen';

const P = '0193b6a0-0000-7000-8000-000000000201';

describe('NFR-01 새로 고침 첫 화면', () => {
  it('NFR-01 주소에서 페이지 id (base path·쿼리·해시)', () => {
    expect(pageIdFromLocation(`/p/${P}`)).toBe(P);
    expect(pageIdFromLocation(`/p/${P}?thread=x`)).toBe(P);
    expect(pageIdFromLocation('/')).toBeNull();
    expect(pageIdFromLocation('/p/not-a-page')).toBeNull();
  });

  it('NFR-01 /p/:id로 들어오면 로그인 확인 직후 GET /pages/:id를 bootstrap을 기다리지 않고 받는다', async () => {
    history.replaceState({}, '', `/p/${P}`);
    const calls = mockFetch((url) =>
      url.endsWith(`/pages/${P}`) ? json({ id: P }, 500) : json({}, 404),
    );
    setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: ME });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let auth!: (v: unknown) => void;
    startFirstScreen(qc, new Promise((r) => (auth = r)));
    await Promise.resolve();
    expect(calls).toHaveLength(0); // 로그인 확인 전에는 보내지 않는다
    auth({ user: ME });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.map((c) => c.url)).toEqual([expect.stringMatching(new RegExp(`/pages/${P}$`))]);
    expect(calls.some((c) => c.url.endsWith('/bootstrap'))).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(qc.getQueryState(qk.page(P))?.fetchStatus).not.toBe('fetching');
    setSession(null);
    history.replaceState({}, '', '/');
  });
});

describe('NFR-01 boot-fetch.js 결과', () => {
  it('NFR-01 앱보다 먼저 받은 페이지 응답을 쓰고, 계약(PageDto)에 맞지 않으면 평소처럼 GET /pages로 다시 받는다', async () => {
    history.replaceState({}, '', `/p/${P}`);
    const calls = mockFetch(() => json({}, 404));
    const body = { id: P, title: '먼저 받은 페이지' };
    (globalThis as { __libroBoot?: unknown }).__libroBoot = {
      refresh: null,
      page: Promise.resolve({ id: P, body }),
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    startFirstScreen(qc, Promise.resolve({ user: ME }));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    // 이 응답은 PageDto가 아니다 → 버리고 한 번 직접 받는다
    expect(calls.filter((c) => c.url.endsWith(`/pages/${P}`))).toHaveLength(1);
    expect((globalThis as { __libroBoot?: { page: unknown } }).__libroBoot?.page).toBeNull();
    delete (globalThis as { __libroBoot?: unknown }).__libroBoot;
    history.replaceState({}, '', '/');
  });
});
