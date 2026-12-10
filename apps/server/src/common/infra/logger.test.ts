import { describe, expect, it } from 'vitest';
import { redactUrl, scrubLogObject } from './logger.js';

describe('ADM-05 로그 위생', () => {
  it('ADM-05 토큰·티켓·본문은 로그에 남지 않는다', () => {
    const out = scrubLogObject({
      password: 'x',
      nested: { refreshToken: 'y', contentJson: { a: 1 } },
      msg: 'Authorization: Bearer abc.def',
      url: '/rt?ticket=secret&cursor=3',
    }) as any;
    expect(JSON.stringify(out)).not.toMatch(/secret|abc\.def|"x"|"y"/);
    expect(out.url).toContain('cursor=3');
    expect(redactUrl('/rt?ticket=abc&cursor=1')).toBe('/rt?ticket=[redacted]&cursor=1');
    expect(redactUrl('/api/v1/files/x/raw?exp=1&sig=SECRET')).toBe(
      '/api/v1/files/x/raw?exp=1&sig=[redacted]',
    );
  });
});
