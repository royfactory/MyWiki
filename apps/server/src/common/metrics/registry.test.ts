import { describe, expect, it } from 'vitest';
import { parsePrometheus, sample } from '../../../test/integration/prom-text.js';
import { Counter, Gauge, Histogram, labelValue, Registry } from './registry.js';
import { metricsAuthorized, methodLabel, routeLabel, statusLabel } from './metrics.js';

describe('NFR-07 레지스트리 (Prometheus 텍스트 형식)', () => {
  it('NFR-07 counter·gauge·histogram을 파싱 가능한 형식으로 낸다', async () => {
    const r = new Registry();
    const c = r.register(new Counter({ name: 't_total', help: '수\n줄', labels: ['a'] }));
    const g = r.register(new Gauge({ name: 't_gauge', help: 'g', collect: () => [[{}, 3]] }));
    const h = r.register(
      new Histogram({ name: 't_seconds', help: 'h', labels: ['k'], buckets: [0.1, 1] }),
    );
    c.inc({ a: 'x"y\\z' });
    c.inc({ a: 'x"y\\z' }, 2);
    h.observe({ k: 'a' }, 0.05);
    h.observe({ k: 'a' }, 0.5);
    h.observe({ k: 'a' }, 5);
    void g;
    const fams = parsePrometheus(await r.render());
    expect(fams.get('t_total')!.type).toBe('counter');
    expect(sample(fams, 't_total', { a: 'x"y\\z' })).toBe(3);
    expect(sample(fams, 't_gauge')).toBe(3);
    expect(sample(fams, 't_seconds_bucket', { k: 'a', le: '0.1' })).toBe(1);
    expect(sample(fams, 't_seconds_bucket', { k: 'a', le: '1' })).toBe(2);
    expect(sample(fams, 't_seconds_bucket', { k: 'a', le: '+Inf' })).toBe(3);
    expect(sample(fams, 't_seconds_count', { k: 'a' })).toBe(3);
    expect(sample(fams, 't_seconds_sum', { k: 'a' })).toBeCloseTo(5.55);
  });

  it('NFR-07 라벨 값의 UUID·긴 숫자는 :id, 정해지지 않은 라벨 이름은 거부', () => {
    expect(labelValue('/pages/0190a3b4-1c2d-7e8f-9a0b-1c2d3e4f5a6b/x')).toBe('/pages/:id/x');
    expect(labelValue('job 12345678')).toBe('job :id');
    const c = new Counter({ name: 'x_total', help: 'x', labels: ['a'] });
    expect(() => c.inc({ b: 1 })).toThrow();
    expect(() => new Counter({ name: 'bad-name', help: '' })).toThrow();
  });

  it('NFR-07 시계열이 상한을 넘으면 _other 하나로 모은다', async () => {
    const r = new Registry();
    const c = r.register(new Counter({ name: 'y_total', help: 'y', labels: ['a'], maxSeries: 3 }));
    for (let i = 0; i < 10; i++) c.inc({ a: `v${i}` });
    const fams = parsePrometheus(await r.render());
    expect(fams.get('y_total')!.samples).toHaveLength(4);
    expect(sample(fams, 'y_total', { a: '_other' })).toBe(7);
  });

  it('NFR-07 수집 실패한 지표만 빠진다', async () => {
    const r = new Registry();
    r.register(
      new Gauge({
        name: 'bad',
        help: 'b',
        collect: () => {
          throw new Error('db down');
        },
      }),
    );
    r.register(new Gauge({ name: 'good', help: 'g', collect: () => [[{}, 1]] }));
    const fams = parsePrometheus(await r.render());
    expect(fams.has('bad')).toBe(false);
    expect(sample(fams, 'good')).toBe(1);
  });

  it('NFR-07 라벨 묶음: 상태 2xx·메서드·라우트 템플릿', () => {
    expect(statusLabel(204)).toBe('2xx');
    expect(statusLabel(503)).toBe('5xx');
    expect(methodLabel('patch')).toBe('PATCH');
    expect(methodLabel('PROPFIND')).toBe('OTHER');
    expect(routeLabel(undefined)).toBe('unmatched');
  });

  it('NFR-07 토큰 검사: 비면 항상 거부, Bearer 일치만 통과', () => {
    const t = 'm'.repeat(32);
    expect(metricsAuthorized(`Bearer ${t}`, undefined)).toBe(false);
    expect(metricsAuthorized(undefined, t)).toBe(false);
    expect(metricsAuthorized(t, t)).toBe(false);
    expect(metricsAuthorized(`Bearer ${t}x`, t)).toBe(false);
    expect(metricsAuthorized(`Bearer ${t}`, t)).toBe(true);
  });
});
