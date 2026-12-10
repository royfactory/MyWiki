import { describe, expect, it } from 'vitest';
import { writeKind } from './server.js';

// QA2 C1: beforeHandleMessage가 문서를 바꾸는 메시지(sync step2·update)만 골라내는지
const varUint = (n: number) => {
  const out: number[] = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const frame = (address: string, ...nums: number[]) => {
  const a = new TextEncoder().encode(address);
  return new Uint8Array([
    ...varUint(a.length),
    ...a,
    ...nums.flatMap(varUint),
    ...varUint(3),
    1,
    2,
    3,
  ]);
};

describe('QA2 C1 writeKind', () => {
  const addr = 'page:01a25f59-7b57-740c-9c5d-11ba608185d2\u0000session-1';
  it('COL-03 Sync·SyncReply의 step2·update만 쓰기로 본다 (주소 길이와 무관)', () => {
    expect(writeKind(frame(addr, 0, 1))).toBe('step2');
    expect(writeKind(frame(addr, 0, 2))).toBe('update');
    expect(writeKind(frame(addr, 4, 1))).toBe('step2');
    expect(writeKind(frame('x'.repeat(300), 0, 2))).toBe('update'); // 2바이트 varint 길이
    expect(writeKind(frame(addr, 0, 0))).toBeNull(); // step1
    expect(writeKind(frame(addr, 1))).toBeNull(); // awareness
    expect(writeKind(frame(addr, 5))).toBeNull(); // stateless
    expect(writeKind(new Uint8Array([200]))).toBeNull(); // 잘린 메시지
  });
});
