/**
 * Prometheus 텍스트 형식(0.0.4) 레지스트리 — 의존성 없이 counter·gauge·histogram만 (09 §4.2).
 * 프로세스(역할)마다 하나. 분위수(p95)는 Prometheus에서 `histogram_quantile`로 계산한다.
 *
 * 라벨 폭증 방지: 라벨 이름은 지표를 만들 때 고정하고, 값은 `labelValue()`로 UUID·숫자 ID를 `:id`로 바꾸고 길이를 자른다.
 * 지표 하나의 시계열이 `maxSeries`를 넘으면 새 조합은 모든 라벨이 `_other`인 시계열 하나로 모은다.
 */
export type LabelValues = Record<string, string | number | boolean>;

export const METRICS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const OTHER = '_other';
const DEFAULT_MAX_SERIES = 500;

/** 라벨 값 정리: UUID·긴 숫자는 `:id`, 최대 120자 */
export function labelValue(v: string | number | boolean): string {
  return String(v)
    .replace(UUID, ':id')
    .replace(/\b\d{6,}\b/g, ':id')
    .slice(0, 120);
}

const escapeLabel = (v: string) =>
  v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const escapeHelp = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const num = (v: number) =>
  Number.isNaN(v) ? 'NaN' : v === Infinity ? '+Inf' : v === -Infinity ? '-Inf' : String(v);

interface MetricOptions {
  name: string;
  help: string;
  labels?: readonly string[];
  maxSeries?: number;
}

abstract class Metric<S> {
  abstract readonly type: 'counter' | 'gauge' | 'histogram';
  readonly name: string;
  readonly help: string;
  readonly labelNames: readonly string[];
  protected readonly series = new Map<string, { labels: string[]; state: S }>();
  private readonly maxSeries: number;

  constructor(o: MetricOptions) {
    if (!NAME.test(o.name)) throw new Error(`metric name: ${o.name}`);
    for (const l of o.labels ?? [])
      if (!LABEL.test(l) || l === 'le' || l === 'quantile') throw new Error(`label name: ${l}`);
    this.name = o.name;
    this.help = o.help;
    this.labelNames = o.labels ?? [];
    this.maxSeries = o.maxSeries ?? DEFAULT_MAX_SERIES;
  }

  protected abstract init(): S;

  protected slot(labels: LabelValues = {}): S {
    for (const k of Object.keys(labels))
      if (!this.labelNames.includes(k)) throw new Error(`${this.name}: unknown label ${k}`);
    let values = this.labelNames.map((n) => (n in labels ? labelValue(labels[n]!) : ''));
    let key = values.join('\u0000');
    if (!this.series.has(key) && this.series.size >= this.maxSeries) {
      values = this.labelNames.map(() => OTHER);
      key = values.join('\u0000');
    }
    let s = this.series.get(key);
    if (!s) this.series.set(key, (s = { labels: values, state: this.init() }));
    return s.state;
  }

  protected labelText(values: string[], extra?: [string, string]): string {
    const pairs = this.labelNames.map((n, i) => `${n}="${escapeLabel(values[i]!)}"`);
    if (extra) pairs.push(`${extra[0]}="${escapeLabel(extra[1])}"`);
    return pairs.length ? `{${pairs.join(',')}}` : '';
  }

  /** 긁기 직전에 값을 채운다 (수집형 게이지) */
  async collect(): Promise<void> {}

  abstract lines(): string[];

  reset() {
    this.series.clear();
  }
}

export class Counter extends Metric<{ v: number }> {
  readonly type = 'counter' as const;
  protected init() {
    return { v: 0 };
  }
  inc(labels?: LabelValues, n = 1) {
    if (n < 0) throw new Error(`${this.name}: counter cannot decrease`);
    this.slot(labels).v += n;
  }
  get(labels?: LabelValues): number {
    return this.slot(labels).v;
  }
  lines() {
    return [...this.series.values()].map(
      (s) => `${this.name}${this.labelText(s.labels)} ${num(s.state.v)}`,
    );
  }
}

type Collector = () => Promise<Array<[LabelValues, number]>> | Array<[LabelValues, number]>;

/** 직접 넣거나(set·inc·dec) 긁을 때 계산한다(collect). 수집형은 매번 시계열을 새로 만든다 */
export class Gauge extends Metric<{ v: number }> {
  readonly type: 'gauge' | 'counter' = 'gauge';
  private collector?: Collector;
  constructor(o: MetricOptions & { collect?: Collector; asCounter?: boolean }) {
    super(o);
    this.collector = o.collect;
    if (o.asCounter) this.type = 'counter';
  }
  protected init() {
    return { v: 0 };
  }
  /** 역할을 시작할 때 수집 함수를 바꿔 끼운다 (테스트에서 여러 번 만들 때도) */
  setCollector(c: Collector | undefined) {
    this.collector = c;
  }
  set(labels: LabelValues, v: number) {
    this.slot(labels).v = v;
  }
  inc(labels?: LabelValues, n = 1) {
    this.slot(labels).v += n;
  }
  dec(labels?: LabelValues, n = 1) {
    this.slot(labels).v -= n;
  }
  get(labels?: LabelValues): number {
    return this.slot(labels).v;
  }
  override async collect() {
    if (!this.collector) return;
    const rows = await this.collector();
    this.series.clear();
    for (const [l, v] of rows) this.slot(l).v = v;
  }
  lines() {
    return [...this.series.values()].map(
      (s) => `${this.name}${this.labelText(s.labels)} ${num(s.state.v)}`,
    );
  }
}

/** 지연(초) 기본 구간 */
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30] as const;

export class Histogram extends Metric<{ counts: number[]; sum: number; count: number }> {
  readonly type = 'histogram' as const;
  readonly buckets: readonly number[];
  constructor(o: MetricOptions & { buckets?: readonly number[] }) {
    super(o);
    this.buckets = [...(o.buckets ?? LATENCY_BUCKETS)].sort((a, b) => a - b);
  }
  protected init() {
    return { counts: this.buckets.map(() => 0), sum: 0, count: 0 };
  }
  observe(labels: LabelValues | undefined, v: number) {
    if (!Number.isFinite(v)) return;
    const s = this.slot(labels);
    for (let i = 0; i < this.buckets.length; i++) if (v <= this.buckets[i]!) s.counts[i]! += 1;
    s.sum += v;
    s.count += 1;
  }
  /** 시작 시각을 잡고, 끝낼 때 부르면 걸린 초를 기록한다 */
  startTimer(labels?: LabelValues): (more?: LabelValues) => number {
    const t0 = process.hrtime.bigint();
    return (more) => {
      const sec = Number(process.hrtime.bigint() - t0) / 1e9;
      this.observe({ ...labels, ...more }, sec);
      return sec;
    };
  }
  count(labels?: LabelValues): number {
    return this.slot(labels).count;
  }
  lines() {
    const out: string[] = [];
    for (const s of this.series.values()) {
      this.buckets.forEach((b, i) =>
        out.push(
          `${this.name}_bucket${this.labelText(s.labels, ['le', num(b)])} ${s.state.counts[i]}`,
        ),
      );
      out.push(`${this.name}_bucket${this.labelText(s.labels, ['le', '+Inf'])} ${s.state.count}`);
      out.push(`${this.name}_sum${this.labelText(s.labels)} ${num(s.state.sum)}`);
      out.push(`${this.name}_count${this.labelText(s.labels)} ${s.state.count}`);
    }
    return out;
  }
}

export type AnyMetric = Counter | Gauge | Histogram;

export class Registry {
  private readonly metrics = new Map<string, AnyMetric>();

  /** 같은 이름이 있으면 그것을 돌려준다 (모듈을 여러 번 불러도 하나) */
  register<M extends AnyMetric>(m: M): M {
    const existing = this.metrics.get(m.name);
    if (existing) return existing as M;
    this.metrics.set(m.name, m);
    return m;
  }

  get(name: string): AnyMetric | undefined {
    return this.metrics.get(name);
  }

  /**
   * 텍스트 형식. 수집에 실패한 지표(DB 끊김 등)는 빠지고 나머지는 나간다.
   * 시계열이 없는 지표도 HELP·TYPE은 낸다 (어떤 지표가 있는지 보이게)
   */
  async render(): Promise<string> {
    const out: string[] = [];
    for (const m of this.metrics.values()) {
      try {
        await m.collect();
      } catch {
        continue;
      }
      out.push(
        `# HELP ${m.name} ${escapeHelp(m.help)}`,
        `# TYPE ${m.name} ${m.type}`,
        ...m.lines(),
      );
    }
    return `${out.join('\n')}\n`;
  }

  /** 테스트용 */
  resetAll() {
    for (const m of this.metrics.values()) m.reset();
  }
}
