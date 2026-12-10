import { describe, expect, it } from 'vitest';
import { normalizeBase } from '../../vite.config';
import { apiUrl, appPath, BASE, stripBase, wsUrl } from './basePath';

describe('UX-08 base path', () => {
  it('UX-08 LIBRO_BASE_PATH 정규화: 앞뒤 슬래시', () => {
    expect(normalizeBase(undefined)).toBe('/');
    expect(normalizeBase('/')).toBe('/');
    expect(normalizeBase('/code/ports/5280')).toBe('/code/ports/5280/');
    expect(normalizeBase('code/ports/5280/')).toBe('/code/ports/5280/');
  });

  it('UX-08 모든 URL이 BASE에서 나온다 (테스트 빌드는 "/")', () => {
    expect(BASE).toBe('/');
    expect(apiUrl('/auth/login')).toBe('/api/v1/auth/login');
    expect(apiUrl('bootstrap')).toBe('/api/v1/bootstrap');
    expect(appPath('/p/abc')).toBe('/p/abc');
    expect(stripBase('/p/abc')).toBe('/p/abc');
  });

  it('UX-08 WS는 현재 origin의 ws/wss + base', () => {
    expect(
      wsUrl('rt', { ticket: 'a b', cursor: 5 }, { protocol: 'https:', host: 'x.cloudfront.net' }),
    ).toBe('wss://x.cloudfront.net/rt?ticket=a+b&cursor=5');
    expect(wsUrl('collab', undefined, { protocol: 'http:', host: '127.0.0.1:5280' })).toBe(
      'ws://127.0.0.1:5280/collab',
    );
  });
});
