import { describe, expect, it } from 'vitest';
import { resolveTheme, useTheme } from './theme';

describe('UX-04 테마', () => {
  it('UX-04 시스템 설정을 따르고 수동이면 그 값', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });
  it('UX-04 toggle은 보이는 테마의 반대로 바꾸고 기억한다', () => {
    useTheme.getState().setPref('light');
    useTheme.getState().toggle();
    expect(useTheme.getState().theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('libro.theme')).toBe('dark');
  });
});
