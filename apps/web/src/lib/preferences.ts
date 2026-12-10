import { UserPreferences, type UpdateUserPreferencesBody } from '@libro/shared';
import { create } from 'zustand';
import { api } from '../api/client';
import { useDbPrefs } from '../features/database/store';
import { clampSidebar, useUi } from '../stores/ui';
import { THEME_KEY, useTheme } from './theme';

// 사용자 UI 설정 (GET·PATCH /me/preferences, 기기 사이 공유): 테마·사이드바 폭/접힘·DB 행 여는 방식·새 페이지 기본.
// - 로그인 뒤 한 번 받아서 화면 스토어에 적용한다. 스토어는 지금처럼 localStorage에도 둔다(오프라인·실패 시 그 값)
// - 바꾸면 0.8초 모아 PATCH. 실패하면 남겨 두었다가 다음 변경·온라인 때 다시 보낸다
// - 처음 한 번(기기·사용자마다): 서버 값이 기본값인데 이 기기에 저장해 둔 값이 있으면 그 값을 서버로 옮긴다
// - 트리 펼침·최근 슬래시 블록처럼 기기마다 다른 것은 서버로 보내지 않는다

const DEFAULTS = UserPreferences.parse({});
type Key = keyof UserPreferences;
const KEYS = Object.keys(DEFAULTS) as Key[];
export const MIGRATED_KEY = (userId: string) => `libro.prefs.migrated.${userId}`;
const DEBOUNCE_MS = 800;

/** 서버에만 있는 값(새 페이지 기본)과 마지막으로 받은 설정 */
export const usePreferences = create<{ prefs: UserPreferences; loaded: boolean }>(() => ({
  prefs: DEFAULTS,
  loaded: false,
}));

/** 지금 화면 스토어의 값 */
function localValues(): Pick<
  UserPreferences,
  'rowOpenMode' | 'theme' | 'sidebarWidth' | 'sidebarCollapsed'
> {
  const ui = useUi.getState();
  return {
    rowOpenMode: useDbPrefs.getState().openMode,
    theme: useTheme.getState().pref,
    sidebarWidth: clampSidebar(ui.sidebarWidth),
    sidebarCollapsed: ui.sidebarCollapsed,
  };
}

/** 이 기기에 사용자가 직접 저장해 둔 값만 (처음 이전용) */
function storedLocal(): UpdateUserPreferencesBody {
  const out: UpdateUserPreferencesBody = {};
  const read = (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const theme = read(THEME_KEY);
  if (theme === 'light' || theme === 'dark' || theme === 'system') out.theme = theme;
  try {
    const ui = JSON.parse(read('libro.ui') ?? 'null')?.state;
    if (typeof ui?.sidebarWidth === 'number') out.sidebarWidth = clampSidebar(ui.sidebarWidth);
    if (typeof ui?.sidebarCollapsed === 'boolean') out.sidebarCollapsed = ui.sidebarCollapsed;
    const db = JSON.parse(read('libro.db') ?? 'null')?.state;
    if (db?.openMode === 'side' || db?.openMode === 'center' || db?.openMode === 'full')
      out.rowOpenMode = db.openMode;
  } catch {
    // 읽을 수 없으면 옮기지 않는다
  }
  return out;
}

let applying = false;
/** 서버 값을 화면 스토어에 (보내기 감시가 다시 보내지 않게) */
function applyToStores(p: UserPreferences) {
  applying = true;
  try {
    if (useDbPrefs.getState().openMode !== p.rowOpenMode)
      useDbPrefs.getState().setOpenMode(p.rowOpenMode);
    if (useTheme.getState().pref !== p.theme) useTheme.getState().setPref(p.theme);
    const ui = useUi.getState();
    if (ui.sidebarWidth !== p.sidebarWidth) ui.setSidebarWidth(p.sidebarWidth);
    if (ui.sidebarCollapsed !== p.sidebarCollapsed)
      useUi.setState({ sidebarCollapsed: p.sidebarCollapsed });
  } finally {
    applying = false;
  }
  usePreferences.setState({ prefs: p, loaded: true });
}

export const fetchPreferences = async () =>
  UserPreferences.parse(await api('GET', '/me/preferences'));
export const patchPreferences = async (body: UpdateUserPreferencesBody) =>
  UserPreferences.parse(await api('PATCH', '/me/preferences', { body }));

/** 새 페이지 기본(작은 글씨·전체 폭)처럼 화면 스토어가 없는 값 */
export function setPreference(patch: UpdateUserPreferencesBody) {
  usePreferences.setState((s) => ({ prefs: { ...s.prefs, ...patch } }));
  queue(patch);
}

let pending: UpdateUserPreferencesBody = {};
let timer: ReturnType<typeof setTimeout> | undefined;
let active = false;

function queue(patch: UpdateUserPreferencesBody) {
  pending = { ...pending, ...patch };
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), DEBOUNCE_MS);
}

export async function flush() {
  if (!active || !Object.keys(pending).length) return;
  const body = pending;
  pending = {};
  try {
    const p = await patchPreferences(body);
    usePreferences.setState({ prefs: p, loaded: true });
  } catch {
    // 오프라인·실패: 로컬 값은 그대로, 다음 변경·온라인 때 다시
    pending = { ...body, ...pending };
  }
}

/**
 * 로그인 뒤 셸에서 한 번. 받기 → (처음이면 이전) → 적용 → 변경 감시. 돌려준 함수로 멈춘다(로그아웃)
 */
export function startPreferencesSync(userId: string): () => void {
  active = true;
  let stopped = false;
  let last = localValues();
  const onChange = () => {
    if (applying || stopped) return;
    const now = localValues();
    const diff: UpdateUserPreferencesBody = {};
    for (const k of Object.keys(now) as (keyof typeof now)[])
      if (now[k] !== last[k]) (diff as Record<string, unknown>)[k] = now[k];
    last = now;
    if (Object.keys(diff).length) queue(diff);
  };
  const unsubs = [
    useDbPrefs.subscribe(onChange),
    useTheme.subscribe(onChange),
    useUi.subscribe(onChange),
  ];
  const onOnline = () => void flush();
  window.addEventListener('online', onOnline);

  void (async () => {
    let server: UserPreferences;
    try {
      server = await fetchPreferences();
    } catch {
      return; // 못 받으면 로컬 값으로 (변경은 계속 보낸다)
    }
    if (stopped) return;
    const migrated = (() => {
      try {
        return localStorage.getItem(MIGRATED_KEY(userId)) === '1';
      } catch {
        return true;
      }
    })();
    const move: UpdateUserPreferencesBody = {};
    if (!migrated) {
      const local = storedLocal();
      for (const k of KEYS) {
        const v = (local as Record<string, unknown>)[k];
        if (v !== undefined && server[k] === DEFAULTS[k] && v !== DEFAULTS[k])
          (move as Record<string, unknown>)[k] = v;
      }
      try {
        if (Object.keys(move).length) server = await patchPreferences(move);
        localStorage.setItem(MIGRATED_KEY(userId), '1');
      } catch {
        // 다음 로그인 때 다시
      }
    }
    if (stopped) return;
    // 받는 사이 이 화면에서 바꾼 값(보낼 대기)은 서버 값보다 우선
    applyToStores({ ...server, ...move, ...pending } as UserPreferences);
    last = localValues();
  })();

  return () => {
    stopped = true;
    active = false;
    clearTimeout(timer);
    pending = {};
    unsubs.forEach((u) => u());
    window.removeEventListener('online', onOnline);
  };
}

export const preferenceKeys = KEYS;
