// 사용자 화면(5280) 정적 자산 미리 압축 (NFR-01·05). 빌드 결과의 글자 파일마다 .br·.gz를 옆에 만든다.
// serve-proxied.mjs가 Accept-Encoding을 보고 골라 보낸다. 소스맵은 사용자가 받지 않으므로 뺀다
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

export const COMPRESSIBLE = new Set([
  '.js',
  '.mjs',
  '.css',
  '.html',
  '.json',
  '.svg',
  '.txt',
  '.webmanifest',
]);
const MIN_BYTES = 1024;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

/** dir 아래 압축할 파일마다 .br·.gz. 만든 파일 수와 원래·br 크기 합 */
export function precompress(dir) {
  let count = 0;
  let raw = 0;
  let br = 0;
  for (const p of files(dir)) {
    if (!COMPRESSIBLE.has(extname(p))) continue;
    const buf = readFileSync(p);
    if (buf.length < MIN_BYTES) continue;
    const b = brotliCompressSync(buf, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 10,
        [constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
      },
    });
    writeFileSync(`${p}.br`, b);
    writeFileSync(`${p}.gz`, gzipSync(buf, { level: 9 }));
    count += 1;
    raw += buf.length;
    br += b.length;
  }
  return { count, raw, br };
}

/** Accept-Encoding(q=0 제외)에서 br → gzip 순으로, 미리 만든 파일이 있을 때만 */
export function pickEncoding(header, file) {
  if (!COMPRESSIBLE.has(extname(file))) return null;
  const accepted = new Set(
    String(header ?? '')
      .split(',')
      .map((x) => x.trim().split(';'))
      .filter(([, q]) => !q || !/^q=0(\.0*)?$/.test(q.trim()))
      .map(([name]) => name.toLowerCase()),
  );
  for (const [name, ext] of [
    ['br', '.br'],
    ['gzip', '.gz'],
  ])
    if (accepted.has(name) && existsSync(file + ext)) return { name, path: file + ext };
  return null;
}
