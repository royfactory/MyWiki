import { describe, expect, it } from 'vitest';
import { blockHashes, changeRatio, verificationStatus } from './verification.repo.js';

const p = (id: string, text: string) => ({
  type: 'paragraph',
  attrs: { blockId: id },
  content: [{ type: 'text', text }],
});

describe('VRF-01 검증 후 수정됨 비율', () => {
  it('VRF-01 10블록 중 2개 수정은 30% 미만, 3개는 30%', () => {
    const base = {
      type: 'doc',
      content: Array.from({ length: 10 }, (_, i) => p(`B${i}`, `t${i}`)),
    };
    const v = blockHashes(base);
    const two = { ...base, content: base.content.map((b, i) => (i < 2 ? p(`B${i}`, 'x') : b)) };
    const three = { ...base, content: base.content.map((b, i) => (i < 3 ? p(`B${i}`, 'x') : b)) };
    expect(changeRatio(v, blockHashes(two))).toBeLessThan(0.3);
    expect(changeRatio(v, blockHashes(three))).toBeGreaterThanOrEqual(0.3);
  });
  it('VRF-01 추가·삭제도 바뀐 블록으로 센다', () => {
    const v = blockHashes({ type: 'doc', content: [p('A', 'a'), p('B', 'b')] });
    expect(changeRatio(v, blockHashes({ type: 'doc', content: [p('A', 'a'), p('C', 'c')] }))).toBe(
      1,
    );
    expect(changeRatio(v, v)).toBe(0);
  });
  it('VRF-01 만료 상태: 14일 전부터 expiring, 지나면 expired', () => {
    const now = Date.parse('2026-12-10T00:00:00Z');
    expect(verificationStatus(null, now)).toBe('verified');
    expect(verificationStatus('2027-01-10T00:00:00Z', now)).toBe('verified');
    expect(verificationStatus('2026-12-20T00:00:00Z', now)).toBe('expiring');
    expect(verificationStatus('2026-12-09T00:00:00Z', now)).toBe('expired');
  });
});

describe('VRF-01 해시 정규화', () => {
  it('VRF-01 키 순서·null 속성·빈 attrs가 달라도 같은 블록으로 본다', () => {
    const a = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId: 'X' }, content: [{ text: '가', type: 'text' }] },
      ],
    };
    const b = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'X', blockColor: null },
          content: [{ type: 'text', text: '가' }],
        },
      ],
    };
    expect(blockHashes(a)).toEqual(blockHashes(b));
  });
});
