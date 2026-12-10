import { describe, expect, it } from 'vitest';
import { instantiate, replaceVars, todayIn } from './instantiate.js';

describe('TPL-02 변수 치환', () => {
  it('TPL-02 {{오늘}}·{{나}}와 영문 변수를 바꾼다', () => {
    expect(
      replaceVars('{{오늘}} {{나}} {{today}} {{me}} {{other}}', {
        today: '2026-12-10',
        me: '홍길동',
      }),
    ).toBe('2026-12-10 홍길동 2026-12-10 홍길동 {{other}}');
  });
  it('TPL-02 사용자 시간대 날짜', () => {
    const t = new Date('2026-12-09T16:30:00Z');
    expect(todayIn('Asia/Seoul', t)).toBe('2026-12-10');
    expect(todayIn('UTC', t)).toBe('2026-12-09');
    expect(todayIn('Bad/Zone', t)).toBe('2026-12-10');
  });
  it('TPL-02 블록 ID를 새로 만들고 링크 속성은 그대로 둔다', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: null },
          content: [
            { type: 'text', text: '{{나}}', marks: [{ type: 'link', attrs: { href: '/p/x' } }] },
          ],
        },
      ],
    };
    const out = instantiate(doc, { today: 'd', me: 'm' });
    const para = out.content![0]!;
    expect(typeof para.attrs!.blockId).toBe('string');
    expect(para.content![0]!.text).toBe('m');
    expect(para.content![0]!.marks).toEqual([{ type: 'link', attrs: { href: '/p/x' } }]);
  });
});
