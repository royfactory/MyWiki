import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { pickEncoding, precompress } from '../../scripts/precompress.mjs';

// NFR-01·05 사용자 화면(5280) 정적 자산 미리 압축 → serve-proxied가 Accept-Encoding으로 고른다
const dir = mkdtempSync(join(tmpdir(), 'libro-precompress-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('NFR-01 정적 자산 압축 (proxied 빌드)', () => {
  it('NFR-01 js·css·html은 .br·.gz를 만들고, 작은 파일·소스맵·이미지는 그대로', () => {
    mkdirSync(join(dir, 'assets'));
    const js = 'const 세아리브로 = 1;\n'.repeat(500);
    writeFileSync(join(dir, 'assets/index-abc.js'), js);
    writeFileSync(join(dir, 'assets/index-abc.js.map'), js);
    writeFileSync(
      join(dir, 'index.html'),
      `<!doctype html><title>세아리브로</title>${'<p>x</p>'.repeat(300)}`,
    );
    writeFileSync(join(dir, 'tiny.css'), 'a{}');
    writeFileSync(join(dir, 'logo.png'), Buffer.alloc(4096, 1));
    const r = precompress(dir);
    expect(r.count).toBe(2);
    expect(r.br).toBeLessThan(r.raw / 5);
    expect(brotliDecompressSync(readFileSync(join(dir, 'assets/index-abc.js.br'))).toString()).toBe(
      js,
    );
    expect(gunzipSync(readFileSync(join(dir, 'assets/index-abc.js.gz'))).toString()).toBe(js);
    expect(existsSync(join(dir, 'assets/index-abc.js.map.br'))).toBe(false);
    expect(existsSync(join(dir, 'tiny.css.br'))).toBe(false);
    expect(existsSync(join(dir, 'logo.png.br'))).toBe(false);
  });

  it('NFR-01 Accept-Encoding: br 우선, 없으면 gzip, q=0·미지원·파일 없음은 원본', () => {
    const f = join(dir, 'assets/index-abc.js');
    expect(pickEncoding('gzip, deflate, br, zstd', f)).toEqual({ name: 'br', path: `${f}.br` });
    expect(pickEncoding('gzip', f)).toEqual({ name: 'gzip', path: `${f}.gz` });
    expect(pickEncoding('br;q=0, gzip;q=0.5', f)?.name).toBe('gzip');
    expect(pickEncoding(undefined, f)).toBeNull();
    expect(pickEncoding('br', join(dir, 'tiny.css'))).toBeNull();
    expect(pickEncoding('br', join(dir, 'logo.png'))).toBeNull();
  });
});
