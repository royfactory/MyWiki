import { create } from 'zustand';

// UX-04 테마: 시스템 설정 + 수동(라이트·다크). Ctrl/Cmd+Shift+L로 전환(03 §22).
// public/theme-init.js가 첫 그리기 전에 같은 규칙으로 data-theme을 정한다.

export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';
export const THEME_KEY = 'libro.theme';

const media = () =>
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    // 기본값
  }
  return 'system';
}

export const resolveTheme = (pref: ThemePref, systemDark: boolean): Theme =>
  pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;

interface ThemeState {
  pref: ThemePref;
  theme: Theme;
  setPref: (pref: ThemePref) => void;
  /** 지금 보이는 테마의 반대로 (수동) */
  toggle: () => void;
}

function apply(theme: Theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

export const useTheme = create<ThemeState>((set, get) => {
  const pref = readThemePref();
  return {
    pref,
    theme: resolveTheme(pref, media()?.matches ?? false),
    setPref: (next) => {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // 이번 세션만
      }
      const theme = resolveTheme(next, media()?.matches ?? false);
      apply(theme);
      set({ pref: next, theme });
    },
    toggle: () => get().setPref(get().theme === 'dark' ? 'light' : 'dark'),
  };
});

/** 앱 시작 시 한 번: 시스템 설정이 바뀌면 따라간다(pref가 system일 때만) */
export function startThemeSync() {
  const m = media();
  apply(useTheme.getState().theme);
  const onChange = () => {
    const { pref } = useTheme.getState();
    if (pref !== 'system') return;
    const theme = resolveTheme('system', m?.matches ?? false);
    apply(theme);
    useTheme.setState({ theme });
  };
  m?.addEventListener('change', onChange);
  return () => m?.removeEventListener('change', onChange);
}
