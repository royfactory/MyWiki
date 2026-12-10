import { describe, expect, it } from 'vitest';
import { cellFromText, formatCsv, guessType, parseCsv } from './csv.js';
import { convertValue } from './values.js';

describe('DB-08 CSV', () => {
  it('DB-08 따옴표·쉼표·줄바꿈·BOM을 처리한다', () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","줄\n바꿈"\r\n"""q"""\n')).toEqual([
      ['a', 'b'],
      ['x, y', '줄\n바꿈'],
      ['"q"'],
    ]);
  });
  it('DB-08 내보내기는 BOM·CRLF·수식 주입 방지 (음수는 그대로)', () => {
    expect(formatCsv([['=1+1', '-3', 'a,b']])).toBe('\uFEFF\'=1+1,-3,"a,b"\r\n');
  });
  it('DB-08 타입 추정', () => {
    expect(guessType(['1', '2,000', '3.5'])).toBe('number');
    expect(guessType(['2026-12-01', '2026/1/2'])).toBe('date');
    expect(guessType(['예', '아니오'])).toBe('checkbox');
    expect(guessType(['https://a.com'])).toBe('url');
    expect(guessType(['A', 'B', 'A', 'B', 'A', 'B'])).toBe('select');
    expect(guessType(['자유 문장 하나', '다른 문장', '또 다른 문장'])).toBe('text');
  });
  it('DB-02 타입 변환 규칙', () => {
    const opts = { options: [{ id: 'a', name: '원단', color: 'blue' as const }] };
    expect(
      convertValue({ type: 'text', config: {} }, { type: 'number', config: {} }, '₩1,200'),
    ).toBe(1200);
    expect(
      convertValue({ type: 'text', config: {} }, { type: 'select', config: opts }, '원단'),
    ).toBe('a');
    expect(
      convertValue({ type: 'text', config: {} }, { type: 'select', config: opts }, '없음'),
    ).toBeNull();
    expect(
      convertValue({ type: 'select', config: opts }, { type: 'multi_select', config: opts }, 'a'),
    ).toEqual(['a']);
    expect(convertValue({ type: 'number', config: {} }, { type: 'text', config: {} }, 3)).toBe('3');
    expect(cellFromText({ type: 'date', config: {} }, '2026.3.4')).toEqual({ start: '2026-03-04' });
  });
});
