import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDbPrefs } from '../features/database/store';
import { useUi } from '../stores/ui';
import { json, mockFetch } from '../test-utils';
import { MIGRATED_KEY, startPreferencesSync, usePreferences } from './preferences';
import { THEME_KEY, useTheme } from './theme';

// 사용자 UI 설정 서버 동기화 (GET·PATCH /me/preferences)

const U = '0193b6a0-0000-7000-8000-0000000000aa';
const server = (over: Record<string, unknown> = {}) => ({
  rowOpenMode: 'side',
  theme: 'system',
  sidebarWidth: 260,
  sidebarCollapsed: false,
  smallTextDefault: false,
  fullWidthDefault: false,
  ...over,
});
const flushAll = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let stop: (() => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  useDbPrefs.setState({ openMode: 'side' });
  useUi.setState({ sidebarWidth: 260, sidebarCollapsed: false });
  useTheme.getState().setPref('system');
  localStorage.clear();
  usePreferences.setState({ loaded: false });
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.useRealTimers();
});

describe('사용자 UI 설정 동기화', () => {
  it('로그인 뒤 서버 값을 화면 스토어에 적용한다 (다른 기기에서 바꾼 테마·행 여는 방식)', async () => {
    localStorage.setItem(MIGRATED_KEY(U), '1');
    mockFetch(() => json(server({ theme: 'dark', rowOpenMode: 'center', sidebarWidth: 320 })));
    stop = startPreferencesSync(U);
    await vi.waitFor(() => expect(usePreferences.getState().loaded).toBe(true));
    expect(useTheme.getState().pref).toBe('dark');
    expect(useDbPrefs.getState().openMode).toBe('center');
    expect(useUi.getState().sidebarWidth).toBe(320);
  });

  it('처음 한 번: 이 기기에 저장한 값을 서버가 기본값일 때만 옮긴다', async () => {
    localStorage.setItem(THEME_KEY, 'dark');
    localStorage.setItem('libro.db', JSON.stringify({ state: { openMode: 'full' }, version: 0 }));
    const calls = mockFetch((_u, init) =>
      init.method === 'PATCH'
        ? json(server({ ...JSON.parse(String(init.body)), sidebarWidth: 300 }))
        : json(server({ sidebarWidth: 300 })),
    );
    stop = startPreferencesSync(U);
    await vi.waitFor(() => expect(usePreferences.getState().loaded).toBe(true));
    const patch = calls.find((c) => c.init.method === 'PATCH')!;
    expect(JSON.parse(String(patch.init.body))).toEqual({ theme: 'dark', rowOpenMode: 'full' });
    expect(localStorage.getItem(MIGRATED_KEY(U))).toBe('1');
    expect(useUi.getState().sidebarWidth).toBe(300);
  });

  it('바꾸면 모아서 PATCH, 실패하면 남겨 두었다가 다음에 다시 보낸다', async () => {
    localStorage.setItem(MIGRATED_KEY(U), '1');
    let fail = true;
    const calls = mockFetch((_u, init) =>
      init.method === 'PATCH'
        ? fail
          ? json({ error: { code: 'NETWORK', message: 'x' } }, 503)
          : json(server(JSON.parse(String(init.body))))
        : json(server()),
    );
    stop = startPreferencesSync(U);
    await vi.waitFor(() => expect(usePreferences.getState().loaded).toBe(true));
    useDbPrefs.getState().setOpenMode('center');
    useUi.getState().setSidebarWidth(300);
    await vi.advanceTimersByTimeAsync(900);
    await flushAll();
    const first = calls.filter((c) => c.init.method === 'PATCH');
    expect(JSON.parse(String(first[0]!.init.body))).toEqual({
      rowOpenMode: 'center',
      sidebarWidth: 300,
    });
    expect(useDbPrefs.getState().openMode).toBe('center'); // 로컬 유지
    fail = false;
    useTheme.getState().setPref('light');
    await vi.advanceTimersByTimeAsync(900);
    await vi.waitFor(() => expect(calls.filter((c) => c.init.method === 'PATCH')).toHaveLength(2));
    const second = calls.filter((c) => c.init.method === 'PATCH')[1]!;
    expect(JSON.parse(String(second.init.body))).toEqual({
      rowOpenMode: 'center',
      sidebarWidth: 300,
      theme: 'light',
    });
  });
});
