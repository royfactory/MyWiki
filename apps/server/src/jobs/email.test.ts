import { describe, expect, it } from 'vitest';
import { inertText } from './email.js';

describe('L-6 메일 본문 문자열 무력화', () => {
  it('L-6 URL·도메인·IP·전각 점이 링크로 인식되지 않게 끊는다', () => {
    const out = inertText(
      'https://evil.example www.x.com 10.0.0.1 악성。com evil．com 한글.도메인 a｡b',
    );
    expect(out).not.toMatch(/:\/\//);
    expect(out).not.toMatch(/[\p{L}\p{N}][.。．｡][\p{L}\p{N}]/u);
    expect(out.replace(/\u200B/g, '')).toBe(
      'https://evil.example www.x.com 10.0.0.1 악성。com evil．com 한글.도메인 a｡b',
    );
  });
  it('L-6 줄바꿈을 없애고 길이를 자른다', () => {
    expect(inertText('a\nb\tc', 3)).toBe('a b');
  });
});
