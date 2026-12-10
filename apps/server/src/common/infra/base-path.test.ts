import { describe, expect, it } from 'vitest';
import { rewriteUrl, stripBasePath } from './base-path.js';
import { normalizeBasePath } from '../../config.js';

describe('UX-08 base path', () => {
  const prefixes = ['/code/ports/5280/'];
  it('UX-08 접두사가 붙은 경로와 안 붙은 경로를 모두 받는다', () => {
    expect(rewriteUrl('/code/ports/5280/api/v1/healthz?x=1', prefixes)).toBe('/api/v1/healthz?x=1');
    expect(rewriteUrl('/api/v1/healthz', prefixes)).toBe('/api/v1/healthz');
    expect(stripBasePath('/code/ports/5280/rt', prefixes)).toEqual({
      path: '/rt',
      prefix: '/code/ports/5280/',
    });
    expect(stripBasePath('/code/ports/52800/rt', prefixes).prefix).toBeNull();
  });
  it('UX-08 base path는 /…/ 모양으로 맞춘다', () => {
    expect(normalizeBasePath('code/ports/5280')).toBe('/code/ports/5280/');
    expect(normalizeBasePath('/')).toBe('/');
    expect(normalizeBasePath('')).toBe('/');
  });
});
