import { inflateSync } from 'node:zlib';

// 테스트용 간이 PDF 글자 추출 (Chromium/Skia PDF): 객체 → 글꼴별 ToUnicode CMap → 쪽 내용 스트림의 Tf·<hex> 해석.
// 일반 PDF 파서가 아니다 — 우리 PDF 내보내기 결과 확인 전용

interface Obj {
  dict: string;
  data: string | null;
}

function objects(buf: Buffer): Map<number, Obj> {
  const s = buf.toString('latin1');
  const objs = new Map<number, Obj>();
  const re = /(\d+) 0 obj\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    if (end < 0) break;
    let dict = s.slice(start, end);
    let data: string | null = null;
    const si = dict.indexOf('stream');
    const head = si >= 0 ? /^stream\r?\n/.exec(dict.slice(si)) : null;
    if (head) {
      const ds = start + si + head[0].length;
      const de = s.lastIndexOf('endstream', end);
      const raw = buf.subarray(ds, de);
      try {
        data = inflateSync(raw).toString('latin1');
      } catch {
        data = raw.toString('latin1');
      }
      dict = dict.slice(0, si);
    }
    objs.set(Number(m[1]), { dict, data });
    re.lastIndex = end;
  }
  return objs;
}

function cmap(t: string): Map<number, string> {
  const map = new Map<number, string>();
  const u16 = (hex: string) => Buffer.from(hex, 'hex').swap16().toString('utf16le');
  for (const b of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const x of b[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g))
      map.set(parseInt(x[1]!, 16), u16(x[2]!));
  for (const b of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const x of b[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = parseInt(x[1]!, 16);
      const hi = parseInt(x[2]!, 16);
      const d = parseInt(x[3]!, 16);
      for (let i = lo; i <= hi; i++) map.set(i, String.fromCodePoint(d + i - lo));
    }
  return map;
}

/** 쪽마다 글자 (줄 = 텍스트 블록) */
export function pdfPageTexts(buf: Buffer): string[] {
  const objs = objects(buf);
  const ref = (dict: string, key: string) => {
    const r = new RegExp(`/${key}\\s+(\\d+) 0 R`).exec(dict);
    return r ? objs.get(Number(r[1])) : undefined;
  };
  const pages = [...objs.values()].filter((o) => /\/Type\s*\/Page\b/.test(o.dict));
  return pages.map((p) => {
    const res = ref(p.dict, 'Resources')?.dict ?? p.dict;
    const fontDict = /\/Font\s*<<([\s\S]*?)>>/.exec(res)?.[1] ?? ref(res, 'Font')?.dict ?? '';
    const fonts = new Map<string, { map: Map<number, string>; two: boolean }>();
    for (const f of fontDict.matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const fo = objs.get(Number(f[2]));
      const tu = fo ? ref(fo.dict, 'ToUnicode') : undefined;
      fonts.set(f[1]!, {
        map: tu?.data ? cmap(tu.data) : new Map(),
        two: /Type0/.test(fo?.dict ?? ''),
      });
    }
    const list =
      /\/Contents\s*\[([^\]]*)\]/.exec(p.dict)?.[1] ??
      /\/Contents\s+(\d+ 0 R)/.exec(p.dict)?.[1] ??
      '';
    const content = [...list.matchAll(/(\d+) 0 R/g)]
      .map((x) => objs.get(Number(x[1]))?.data ?? '')
      .join('\n');
    let cur: { map: Map<number, string>; two: boolean } | undefined;
    let out = '';
    for (const t of content.matchAll(/\/(\w+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]+)>|\bET\b/g)) {
      if (t[1]) cur = fonts.get(t[1]);
      else if (t[2] && cur) {
        const w = cur.two ? 4 : 2;
        for (let i = 0; i < t[2].length; i += w)
          out += cur.map.get(parseInt(t[2].slice(i, i + w), 16)) ?? '';
      } else if (t[0] === 'ET') out += '\n';
    }
    return out;
  });
}
