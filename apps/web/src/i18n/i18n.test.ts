import { describe, expect, it } from 'vitest';
import en from './en.json';
import ko from './ko.json';
import { errorText, t } from './index';

describe('UX-02 i18n', () => {
  it('UX-02 en은 ko와 같은 키를 모두 갖는다', () => {
    // 영어는 복수형 범주(`_one`)를 더 가질 수 있다
    expect(
      Object.keys(en)
        .filter((k) => !k.endsWith('_one'))
        .sort(),
    ).toEqual(Object.keys(ko).sort());
    for (const k of Object.keys(en).filter((k) => k.endsWith('_one')))
      expect(ko).toHaveProperty(k.slice(0, -4));
  });
  it('UX-02 변수 치환과 숫자 형식', () => {
    expect(t('shell.unreadCount', { count: 1200 })).toBe('안 읽은 알림 1,200개');
  });
  it('서버 오류 코드 → 문구, 모르는 코드는 일반 문구 + 코드', () => {
    expect(errorText({ code: 'INVALID_CREDENTIALS' })).toBe(ko['error.INVALID_CREDENTIALS']);
    expect(errorText({ code: 'WEIRD' })).toContain('WEIRD');
    expect(errorText(new Error('x'))).toBe(ko['common.error']);
  });
  it('UX-02 영어 복수형은 Intl.PluralRules로 고른다 (en _one)', async () => {
    const { default: enDict } = await import('./en.json');
    expect(enDict['tree.trashed_one' as keyof typeof enDict]).toBe('Moved 1 page to trash.');
    expect(enDict['tree.trashed' as keyof typeof enDict]).toBe('Moved {count} pages to trash.');
  });
});
