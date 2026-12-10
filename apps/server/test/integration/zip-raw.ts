import { crc32 } from 'node:zlib';

// 테스트용 최소 zip 작성기 (무압축, UTF-8 플래그·Unicode Path 추가 필드 없음) — Windows 탐색기 "압축(ZIP) 폴더"처럼
// 이름 바이트를 그대로 쓴다. CP949 이름 zip을 만들 때 쓴다

let cp949Map: Map<string, number[]> | null = null;
/** 한글 → CP949 바이트 (TextDecoder('euc-kr')의 역표) */
export function encodeCp949(s: string): Buffer {
  if (!cp949Map) {
    cp949Map = new Map();
    const d = new TextDecoder('euc-kr');
    for (let a = 0x81; a <= 0xfe; a++)
      for (let b = 0x41; b <= 0xfe; b++) {
        const ch = d.decode(Buffer.from([a, b]));
        if (ch.length === 1 && ch !== '�' && !cp949Map.has(ch)) cp949Map.set(ch, [a, b]);
      }
  }
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else {
      const bytes = cp949Map.get(ch);
      if (!bytes) throw new Error(`CP949에 없는 글자: ${ch}`);
      out.push(...bytes);
    }
  }
  return Buffer.from(out);
}

export function rawZip(entries: Array<{ name: Buffer; data: Buffer | string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6); // 플래그 없음 (비트 11 = 0)
    lh.writeUInt16LE(0, 8); // 무압축
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(e.name.length, 26);
    locals.push(lh, e.name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(e.name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, e.name);
    offset += 30 + e.name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
