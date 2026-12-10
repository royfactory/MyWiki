/**
 * 테스트용 Prometheus 텍스트 형식(0.0.4) 파서 — 형식이 어긋나면 예외.
 * 확인: HELP·TYPE가 시계열보다 먼저, 이름·라벨 문법, 값이 숫자, histogram은 le 오름차순·누적·+Inf = _count
 */
export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}
export interface Family {
  name: string;
  type: string;
  help: string;
  samples: Sample[];
}

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const SAMPLE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})? (\S+)$/;

function parseLabels(src: string, line: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < src.length) {
    const m = /^([a-zA-Z_][a-zA-Z0-9_]*)="/.exec(src.slice(i));
    if (!m) throw new Error(`bad label: ${line}`);
    i += m[0].length;
    let v = '';
    for (;;) {
      const c = src[i];
      if (c === undefined) throw new Error(`unterminated label: ${line}`);
      if (c === '\\') {
        const n = src[i + 1];
        v += n === 'n' ? '\n' : n;
        i += 2;
      } else if (c === '"') {
        i++;
        break;
      } else {
        v += c;
        i++;
      }
    }
    if (m[1]! in out) throw new Error(`duplicate label ${m[1]}: ${line}`);
    out[m[1]!] = v;
    if (src[i] === ',') i++;
    else if (i < src.length) throw new Error(`bad label sep: ${line}`);
  }
  return out;
}

const toNum = (s: string) =>
  s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : s === 'NaN' ? NaN : Number(s);

export function parsePrometheus(text: string): Map<string, Family> {
  if (!text.endsWith('\n')) throw new Error('must end with newline');
  const fams = new Map<string, Family>();
  let cur: Family | null = null;
  for (const line of text.split('\n')) {
    if (line === '') continue;
    if (line.startsWith('# HELP ')) {
      const [, , n = '', ...rest] = line.split(' ');
      if (!NAME.test(n)) throw new Error(`bad name: ${line}`);
      if (fams.has(n)) throw new Error(`duplicate family ${n}`);
      cur = { name: n, type: '', help: rest.join(' '), samples: [] };
      fams.set(n, cur);
      continue;
    }
    if (line.startsWith('# TYPE ')) {
      const [, , n, type] = line.split(' ');
      if (!cur || cur.name !== n) throw new Error(`TYPE without HELP: ${line}`);
      if (!['counter', 'gauge', 'histogram', 'summary', 'untyped'].includes(type!))
        throw new Error(`bad type: ${line}`);
      cur.type = type!;
      continue;
    }
    if (line.startsWith('#')) continue;
    const m = SAMPLE.exec(line);
    if (!m) throw new Error(`bad sample: ${line}`);
    const name = m[1]!;
    if (!cur) throw new Error(`sample before HELP: ${line}`);
    const base = cur.type === 'histogram' ? name.replace(/_(bucket|sum|count)$/, '') : name;
    if (base !== cur.name) throw new Error(`sample ${name} outside family ${cur.name}`);
    const value = toNum(m[4]!);
    if (Number.isNaN(value) && m[4] !== 'NaN') throw new Error(`bad value: ${line}`);
    cur.samples.push({ name, labels: m[3] ? parseLabels(m[3], line) : {}, value });
  }
  for (const f of fams.values()) if (f.type === 'histogram') checkHistogram(f);
  return fams;
}

function checkHistogram(f: Family) {
  const groups = new Map<string, Sample[]>();
  for (const s of f.samples) {
    const { le: _le, ...rest } = s.labels;
    const k = JSON.stringify(Object.entries(rest).sort());
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  for (const list of groups.values()) {
    const buckets = list.filter((s) => s.name.endsWith('_bucket'));
    const count = list.find((s) => s.name.endsWith('_count'));
    if (!count || !list.some((s) => s.name.endsWith('_sum')))
      throw new Error(`${f.name}: no sum/count`);
    let prevLe = -Infinity;
    let prevV = 0;
    for (const b of buckets) {
      const le = toNum(b.labels.le!);
      if (!(le > prevLe) || b.value < prevV) throw new Error(`${f.name}: buckets not cumulative`);
      prevLe = le;
      prevV = b.value;
    }
    if (prevLe !== Infinity || prevV !== count.value) throw new Error(`${f.name}: +Inf != count`);
  }
}

export const sample = (
  fams: Map<string, Family>,
  name: string,
  labels: Record<string, string> = {},
) =>
  [...fams.values()]
    .flatMap((f) => f.samples)
    .find((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
    ?.value;
