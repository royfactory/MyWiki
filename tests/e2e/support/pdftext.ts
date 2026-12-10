import { inflateSync } from 'node:zlib';

// QA 3차: 의존성 없이 PDF에서 쪽별 글자를 뽑는다(Chromium/Skia PDF 기준 — Type0·Identity-H + ToUnicode, Flate).
// 검증용 최소 구현: 객체 스트림(ObjStm)·암호화는 다루지 않는다.
type Obj = { dict: string; stream: Buffer | null };

function parseObjects(buf: Buffer): Map<number, Obj> {
  const s = buf.toString('latin1');
  const out = new Map<number, Obj>();
  const re = /(\d+)\s+0\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    if (end < 0) break;
    const body = s.slice(start, end);
    const si = body.indexOf('stream');
    let dict = body;
    let stream: Buffer | null = null;
    if (si >= 0 && /^\s*<</.test(body)) {
      dict = body.slice(0, si);
      let ds = start + si + 6;
      if (s[ds] === '\r') ds++;
      if (s[ds] === '\n') ds++;
      const len = /\/Length\s+(\d+)(?!\s+0\s+R)/.exec(dict);
      const de = len ? ds + Number(len[1]) : s.indexOf('endstream', ds);
      let raw = buf.subarray(ds, de);
      if (/\/FlateDecode/.test(dict)) {
        try {
          raw = inflateSync(raw);
        } catch {
          /* 그대로 */
        }
      }
      stream = raw;
    }
    out.set(Number(m[1]), { dict, stream });
    re.lastIndex = end;
  }
  return out;
}

const ref = (v: string | undefined) => (v ? Number(/(\d+)\s+0\s+R/.exec(v)?.[1]) : NaN);

function cmapOf(objs: Map<number, Obj>, fontId: number): Map<number, string> & { width?: number } {
  const f = objs.get(fontId);
  const map: Map<number, string> & { width?: number } = new Map<number, string>();
  const tu = ref(/\/ToUnicode\s+(\d+\s+0\s+R)/.exec(f?.dict ?? '')?.[1]);
  const cm = objs.get(tu)?.stream?.toString('latin1') ?? '';
  const hex = (h: string) => {
    let r = '';
    for (let i = 0; i + 4 <= h.length; i += 4)
      r += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return r;
  };
  const cs = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(cm);
  map.width = cs ? cs[1]!.length : 4;
  for (const blk of cm.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? [])
    for (const [, a, b] of blk.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
      map.set(parseInt(a!, 16), hex(b!));
  for (const blk of cm.match(/beginbfrange([\s\S]*?)endbfrange/g) ?? [])
    for (const [, a, z, b] of blk.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    )) {
      const lo = parseInt(a!, 16);
      const hi = parseInt(z!, 16);
      const base = parseInt(b!, 16);
      for (let c = lo; c <= hi; c++) map.set(c, String.fromCharCode(base + (c - lo)));
    }
  return map;
}

/** key 뒤의 << … >>를 짝 맞춰 꺼낸다(중첩 사전). 간접 참조면 그 객체 사전 */
function dictOf(objs: Map<number, Obj>, d: string, key: string): string {
  const m = new RegExp(`/${key}\\s*(<<|\\d+\\s+0\\s+R)`).exec(d);
  if (!m) return '';
  if (m[1] !== '<<') return objs.get(ref(m[1]))?.dict ?? '';
  let i = m.index + m[0].length;
  const start = i;
  let depth = 1;
  while (i < d.length && depth > 0) {
    if (d.startsWith('<<', i)) {
      depth++;
      i += 2;
    } else if (d.startsWith('>>', i)) {
      depth--;
      i += 2;
    } else i++;
  }
  return d.slice(start, i - 2);
}

function textOfContent(
  objs: Map<number, Obj>,
  content: string,
  resources: string,
  depth = 0,
): string {
  const fonts = new Map<string, Map<number, string> & { width?: number }>();
  const fontDict = dictOf(objs, resources, 'Font');
  for (const [, name, id] of fontDict.matchAll(/\/([\w.+-]+)\s+(\d+)\s+0\s+R/g))
    fonts.set(name!, cmapOf(objs, Number(id)));
  const xo = dictOf(objs, resources, 'XObject');
  let cur: (Map<number, string> & { width?: number }) | undefined;
  let out = '';
  const tok =
    /\/([\w.+-]+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]*)>|\(((?:\\.|[^\\)])*)\)|\b(Tj|TJ|T\*|Td|TD|ET|')\b|\/([\w.+-]+)\s+Do/g;
  let m: RegExpExecArray | null;
  while ((m = tok.exec(content))) {
    if (m[1]) cur = fonts.get(m[1]);
    else if (m[2] !== undefined) {
      const h = m[2];
      const w = cur?.width ?? 4;
      for (let i = 0; i + w <= h.length; i += w)
        out += cur?.get(parseInt(h.slice(i, i + w), 16)) ?? '';
    } else if (m[3] !== undefined) out += m[3];
    else if (m[4] === 'ET' || m[4] === 'T*' || m[4] === "'") out += '\n';
    else if (m[5] && depth < 3) {
      const id = ref(new RegExp(`/${m[5]}\\s+(\\d+\\s+0\\s+R)`).exec(xo)?.[1]);
      const x = objs.get(id);
      if (x?.stream && /\/Subtype\s*\/Form/.test(x.dict)) {
        const res = dictOf(objs, x.dict, 'Resources') || resources;
        out += textOfContent(
          objs,
          x.stream.toString('latin1'),
          `/Font<<${dictOf(objs, `/R<<${res}>>`, 'Font') || fontDict}>> /XObject<<${dictOf(objs, `/R<<${res}>>`, 'XObject')}>>`,
          depth + 1,
        );
      }
    }
  }
  return out;
}

/** 쪽마다 글자 (문서 순서) */
export function pdfText(buf: Buffer): string[] {
  const objs = parseObjects(buf);
  // 쪽 순서: Pages 트리 Kids 순서
  const pageIds: number[] = [];
  const walk = (id: number) => {
    const o = objs.get(id);
    if (!o) return;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] ?? '';
      for (const [, k] of kids.matchAll(/(\d+)\s+0\s+R/g)) walk(Number(k));
    } else if (/\/Type\s*\/Page\b/.test(o.dict)) pageIds.push(id);
  };
  const root = [...objs.entries()].find(([, o]) => /\/Type\s*\/Catalog/.test(o.dict));
  walk(ref(/\/Pages\s+(\d+\s+0\s+R)/.exec(root?.[1].dict ?? '')?.[1]));
  return pageIds.map((id) => {
    const p = objs.get(id)!;
    const res = dictOf(objs, p.dict, 'Resources');
    const cs = /\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/.exec(p.dict)?.[1] ?? '';
    const content = [...cs.matchAll(/(\d+)\s+0\s+R/g)]
      .map(([, c]) => objs.get(Number(c))?.stream?.toString('latin1') ?? '')
      .join('\n');
    return textOfContent(objs, content, res);
  });
}
