import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

// 단축키 판별 (03 §22). 한글 IME 조합 중에는 어떤 단축키도 처리하지 않는다(BLK-10, 루트 규칙 9).

export const isMac = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Ctrl(Windows·Linux) 또는 Cmd(macOS) */
export const mod = (e: KeyboardEvent | ReactKeyboardEvent) => (isMac() ? e.metaKey : e.ctrlKey);

export function composing(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
}

type Shortcut = 'toggleSidebar' | 'toggleTheme' | 'quickSearch' | 'newPage';

/** 전역 단축키 이름 (없으면 null) */
export function shortcutOf(e: KeyboardEvent): Shortcut | null {
  if (composing(e) || !mod(e) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (!e.shiftKey && (e.key === '\\' || e.code === 'Backslash')) return 'toggleSidebar';
  if (e.shiftKey && (k === 'l' || e.code === 'KeyL')) return 'toggleTheme';
  if (!e.shiftKey && (k === 'k' || k === 'p')) return 'quickSearch';
  // 03 §22 새 페이지 (브라우저가 Ctrl+N을 가로채는 환경에서는 데스크톱 앱에서만 동작)
  if (!e.shiftKey && (k === 'n' || e.code === 'KeyN')) return 'newPage';
  return null;
}

export const shortcutLabel = (keys: string) => (isMac() ? keys.replace(/Ctrl/g, '⌘') : keys);
