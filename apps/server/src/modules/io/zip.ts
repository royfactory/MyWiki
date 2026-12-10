import { posix } from 'node:path';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
import { IoFailure } from './io-errors.js';

// IO-01·03 zip 풀기 (메모리). zip slip(../·절대 경로·역슬래시) 거부, 항목 수·풀린 전체 크기 상한(zip bomb),
// 실제로 풀린 바이트를 세어 선언 크기와 다르면 거부(yauzl validateEntrySizes).

export interface ZipLimits {
  maxEntries: number;
  maxTotalBytes: number;
}

/** 경로 → 내용. 경로는 정규화된 posix 상대 경로 (폴더 항목·__MACOSX·.DS_Store 제외) */
export type ZipFiles = Map<string, Buffer>;

/** zip 항목 이름 검사 + 정규화. 바깥을 가리키면 null */
export function safeEntryPath(name: string): string | null {
  if (!name || name.includes('\\') || name.includes('\0')) return null;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  const parts = name.split('/');
  if (parts.some((p) => p === '..')) return null;
  const norm = posix.normalize(name);
  if (norm.startsWith('..') || posix.isAbsolute(norm)) return null;
  return norm.replace(/^\.\//, '');
}

const SKIP = (p: string) =>
  p.startsWith('__MACOSX/') || p.split('/').some((s) => s === '.DS_Store' || s === 'Thumbs.db');

const utf8 = new TextDecoder('utf-8', { fatal: true });
const cp949 = new TextDecoder('euc-kr');

/**
 * 항목 이름 디코드. UTF-8 플래그(일반 목적 비트 11)가 있으면 UTF-8, Info-ZIP Unicode Path(0x7075, CRC 일치)가 있으면 그것,
 * 아니면 바이트가 올바른 UTF-8인지 보고 아니면 CP949(EUC-KR 상위 집합) — Windows 탐색기 "압축(ZIP) 폴더"가 이렇게 만든다.
 * 역슬래시는 경로 구분자로 본다 (CP949 둘째 바이트에는 0x5C가 없다)
 */
export function decodeEntryName(
  raw: Buffer,
  flags: number,
  extraFields: Array<{ id: number; data: Buffer }> = [],
): string {
  let name: string | null = null;
  if (flags & 0x800) name = raw.toString('utf8');
  else {
    const up = extraFields.find((f) => f.id === 0x7075 && f.data.length >= 6 && f.data[0] === 1);
    if (up && up.data.readUInt32LE(1) === crc32(raw)) name = up.data.subarray(5).toString('utf8');
  }
  if (name === null) {
    try {
      name = utf8.decode(raw);
    } catch {
      name = cp949.decode(raw);
    }
  }
  return name.replace(/\\/g, '/');
}

export function isZip(buf: Uint8Array) {
  return (
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
  );
}

/**
 * zip을 푼다. `only`를 주면 그 항목만 푼다(나머지는 선언 크기만 더해 상한을 본다 — docx 점검처럼 일부만 필요할 때
 * 메모리를 줄인다, M5 보안 L-3)
 */
export async function readZip(
  buf: Buffer,
  limits: ZipLimits,
  only?: (path: string) => boolean,
): Promise<ZipFiles> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(
      buf,
      { lazyEntries: true, decodeStrings: false, validateEntrySizes: true },
      (err, z) =>
        err ? reject(new IoFailure('IO_INVALID_FILE', 'zip을 열 수 없습니다')) : resolve(z),
    ),
  );
  if (zip.entryCount > limits.maxEntries)
    throw new IoFailure('IO_TOO_MANY_FILES', `zip 항목이 ${limits.maxEntries}개를 넘습니다`);
  const out: ZipFiles = new Map();
  let total = 0;
  await new Promise<void>((resolve, reject) => {
    const fail = (e: unknown) => {
      zip.close();
      reject(e);
    };
    zip.on('error', (err: Error) =>
      fail(
        /relative path|absolute path|invalid characters/i.test(err.message)
          ? new IoFailure('IO_ZIP_UNSAFE', 'zip에 바깥 경로를 가리키는 항목이 있습니다')
          : new IoFailure('IO_INVALID_FILE', 'zip이 손상되었습니다'),
      ),
    );
    zip.on('end', () => resolve());
    zip.on('entry', (entry: yauzl.Entry) => {
      const fileName = decodeEntryName(
        entry.fileName as unknown as Buffer,
        entry.generalPurposeBitFlag,
        entry.extraFields,
      );
      const path = safeEntryPath(fileName);
      if (path === null)
        return fail(new IoFailure('IO_ZIP_UNSAFE', 'zip에 바깥 경로를 가리키는 항목이 있습니다'));
      if (fileName.endsWith('/') || SKIP(path)) return zip.readEntry();
      if (total + entry.uncompressedSize > limits.maxTotalBytes)
        return fail(new IoFailure('IO_TOO_LARGE', 'zip을 푼 크기가 상한을 넘습니다'));
      if (only && !only(path)) {
        total += entry.uncompressedSize;
        return zip.readEntry();
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err) return fail(new IoFailure('IO_INVALID_FILE', 'zip이 손상되었습니다'));
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => {
          total += c.length;
          if (total > limits.maxTotalBytes) {
            stream.destroy();
            fail(new IoFailure('IO_TOO_LARGE', 'zip을 푼 크기가 상한을 넘습니다'));
          } else chunks.push(c);
        });
        stream.on('error', () => fail(new IoFailure('IO_INVALID_FILE', 'zip이 손상되었습니다')));
        stream.on('end', () => {
          out.set(path, Buffer.concat(chunks));
          zip.readEntry();
        });
      });
    });
    zip.readEntry();
  });
  return out;
}
