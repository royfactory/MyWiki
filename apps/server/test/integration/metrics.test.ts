import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleOpsRequest } from '../../src/common/infra/ops-http.js';
import { createLogger } from '../../src/common/infra/logger.js';
import { installJobQueueMetrics, installRoleMetrics } from '../../src/common/metrics/metrics.js';
import { JobRunner } from '../../src/jobs/runner.js';
import {
  clearRateLimits,
  connectRt,
  login,
  METRICS_TOKEN,
  openDoc,
  pageId,
  sleep,
  startHarness,
  until,
  type Harness,
  type Session,
} from './harness.js';
import { parsePrometheus, sample, type Family } from './prom-text.js';

/*
 * 09 §4.2 운영 지표 (NFR-07 운영에서 확인): 역할마다 포트 바로 아래 GET /metrics, Bearer LIBRO_METRICS_TOKEN.
 * 토큰이 없거나·틀리거나·설정이 비면 404, 맞으면 Prometheus 텍스트 형식, 라벨에 ID(UUID)가 없다
 */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const AUTH = { authorization: `Bearer ${METRICS_TOKEN}` };

let h: Harness;
let worker: Server;
let a: Session;
const urls: Record<'gateway' | 'collab' | 'worker', string> = {
  gateway: '',
  collab: '',
  worker: '',
};

const httpUrl = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

async function apiMetrics(headers: Record<string, string> = AUTH, url = '/metrics') {
  return h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url, headers });
}
async function scrape(role: 'api' | 'gateway' | 'collab' | 'worker'): Promise<Map<string, Family>> {
  if (role === 'api') {
    const r = await apiMetrics();
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    return parsePrometheus(r.body);
  }
  const r = await fetch(`${urls[role]}/metrics`, { headers: AUTH });
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toMatch(/^text\/plain; version=0\.0\.4/);
  return parsePrometheus(await r.text());
}
const num = (v: number | undefined) => v ?? 0;
/** 첫 문단 끝에 글자를 넣는다 */
function typeInto(doc: Y.Doc, text: string) {
  const el = doc.getXmlFragment('default').get(0) as Y.XmlElement;
  let t = el.get(0) as Y.XmlText | undefined;
  if (!t) {
    t = new Y.XmlText();
    el.insert(0, [t]);
  }
  t.insert(t.length, text);
}

beforeAll(async () => {
  h = await startHarness();
  urls.gateway = httpUrl(h.gateway.server);
  urls.collab = httpUrl(h.collab.server);
  // worker 운영 포트와 같은 처리기 (startWorker는 cron·Chromium까지 띄우므로 처리기만)
  installRoleMetrics('worker', 'test', h.conn.pool);
  worker = createServer((req, res) => {
    void handleOpsRequest(req, res, {
      role: 'worker',
      version: 'test',
      conn: h.conn,
      basePrefixes: h.config.basePrefixes,
      metricsToken: h.config.LIBRO_METRICS_TOKEN,
    }).then((ok) => {
      if (!ok && !res.headersSent) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => worker.listen(0, '127.0.0.1', r));
  urls.worker = httpUrl(worker);
  a = await login(h, 'choi.jiwon');
}, 240_000);
afterAll(async () => {
  await new Promise<void>((r) => (worker ? worker.close(() => r()) : r()));
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

describe('NFR-07 /metrics 접근', () => {
  it('NFR-07 토큰이 없거나 틀리면 모든 역할에서 404 (존재를 드러내지 않음)', async () => {
    for (const headers of <Array<Record<string, string>>>[
      {},
      { authorization: 'Bearer wrong' },
      { authorization: METRICS_TOKEN },
    ]) {
      expect((await apiMetrics(headers)).statusCode).toBe(404);
      for (const role of ['gateway', 'collab', 'worker'] as const)
        expect((await fetch(`${urls[role]}/metrics`, { headers })).status, role).toBe(404);
    }
  });

  it('NFR-07 LIBRO_METRICS_TOKEN이 비면 맞는 토큰을 보내도 404', async () => {
    const saved = h.config.LIBRO_METRICS_TOKEN;
    h.config.LIBRO_METRICS_TOKEN = undefined; // API는 같은 설정 객체를 주입받는다
    try {
      expect((await apiMetrics()).statusCode).toBe(404);
    } finally {
      h.config.LIBRO_METRICS_TOKEN = saved;
    }
    const s = createServer((req, res) => {
      void handleOpsRequest(req, res, {
        role: 'gateway',
        version: 'test',
        conn: h.conn,
        basePrefixes: [],
        metricsToken: undefined,
      }).then((ok) => {
        if (!ok) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    expect((await fetch(`${httpUrl(s)}/metrics`, { headers: AUTH })).status).toBe(404);
    expect((await fetch(`${httpUrl(s)}/healthz`)).status).toBe(200);
    await new Promise<void>((r) => s.close(() => r()));
  });

  it('NFR-07 API는 운영 포트 바로 아래만: {base}api/v1/metrics·LB 경로로는 없다', async () => {
    expect((await apiMetrics(AUTH, '/api/v1/metrics')).statusCode).toBe(404);
    expect((await apiMetrics(AUTH, '/code/ports/5280/api/v1/metrics')).statusCode).toBe(404);
    expect((await fetch(`${urls.gateway}/rt/metrics`, { headers: AUTH })).status).toBe(404);
  });
});

describe('NFR-07 지표 내용', () => {
  it('NFR-07 토큰이 맞으면 역할마다 파싱 가능한 형식과 공통 지표(메모리·이벤트 루프·DB 풀)', async () => {
    for (const role of ['api', 'gateway', 'collab', 'worker'] as const) {
      const f = await scrape(role);
      expect(sample(f, 'libro_build_info', { role }), role).toBe(1);
      expect(num(sample(f, 'libro_process_memory_bytes', { type: 'rss' })), role).toBeGreaterThan(
        0,
      );
      expect(sample(f, 'libro_db_pool_connections', { state: 'max' }), role).toBeGreaterThan(0);
      expect(f.get('libro_nodejs_eventloop_delay_seconds')?.type, role).toBe('gauge');
      expect(f.get('libro_http_request_duration_seconds')?.type, role).toBe('histogram');
      expect(f.get('libro_redis_errors_total')?.type, role).toBe('counter');
    }
  });

  it('NFR-07 API 요청 뒤 라우트 템플릿·메서드·상태 묶음 카운터와 지연 histogram이 는다', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    const labels = { method: 'GET', route: '/api/v1/pages/:id', status: '2xx' };
    const before = await scrape('api');
    for (let i = 0; i < 3; i++) expect((await a.api('GET', `/pages/${pid}`)).status).toBe(200);
    expect((await a.api('GET', `/pages/${uuidv7()}`)).status).toBe(404);
    expect((await a.api('GET', `/no-such/${uuidv7()}`)).status).toBe(404);
    const after = await scrape('api');
    const d = (name: string, l: Record<string, string>) =>
      num(sample(after, name, l)) - num(sample(before, name, l));
    expect(d('libro_http_requests_total', labels)).toBe(3);
    expect(d('libro_http_request_duration_seconds_count', labels)).toBe(3);
    expect(d('libro_http_requests_total', { ...labels, status: '4xx' })).toBe(1);
    expect(
      d('libro_http_requests_total', { method: 'GET', route: 'unmatched', status: '4xx' }),
    ).toBe(1);
  });

  it('NFR-04 NFR-07 검색 지연 histogram (빠른·전체)', async () => {
    const before = await scrape('api');
    expect((await a.api('GET', '/search/quick?q=회의')).status).toBe(200);
    expect((await a.api('POST', '/search', { q: '회의' })).status).toBe(200);
    const after = await scrape('api');
    for (const kind of ['quick', 'full'])
      expect(
        num(sample(after, 'libro_search_duration_seconds_count', { kind })) -
          num(sample(before, 'libro_search_duration_seconds_count', { kind })),
        kind,
      ).toBe(1);
  });

  it('NFR-07 Gateway 연결 수·실시간 전달 지연·재전송 수', async () => {
    const before = await scrape('gateway');
    const c = await connectRt(h, a);
    await c.waitFor((f) => f.t === 'ready');
    const p = await a.api('POST', '/pages', { private: true, title: '지표 확인' });
    expect(p.status).toBe(201);
    await c.waitFor((f) => f.t === 'ev' && f.type === 'page.created');
    const mid = await scrape('gateway');
    expect(num(sample(mid, 'libro_gateway_connections'))).toBeGreaterThanOrEqual(1);
    expect(
      num(sample(mid, 'libro_gateway_event_delivery_seconds_count')) -
        num(sample(before, 'libro_gateway_event_delivery_seconds_count')),
    ).toBeGreaterThanOrEqual(1);
    const cursor = String(c.events().at(-1).seq - 1);
    c.close();
    // 커서로 다시 연결하면 마지막 이벤트를 DB에서 다시 보낸다
    const c2 = await connectRt(h, a, { cursor });
    await c2.waitFor((f) => f.t === 'ready');
    c2.close();
    const after = await scrape('gateway');
    expect(
      num(sample(after, 'libro_gateway_events_replayed_total', { reason: 'cursor' })) -
        num(sample(before, 'libro_gateway_events_replayed_total', { reason: 'cursor' })),
    ).toBeGreaterThanOrEqual(1);
  });

  it('NFR-07 Collab 열린 문서·연결 수, 저장 지연, 문서 크기, 거부된 업데이트(readOnly)', async () => {
    const pid = await pageId(h, '불량 유형');
    const before = await scrape('collab');
    const editor = await openDoc(h, a, pid);
    typeInto(editor.doc, ' 지표');
    await until(
      async () =>
        num(
          sample(await scrape('collab'), 'libro_collab_store_duration_seconds_count', {
            outcome: 'ok',
          }),
        ) > num(sample(before, 'libro_collab_store_duration_seconds_count', { outcome: 'ok' })),
      5_000,
      'store observed',
    );
    const viewer = await login(h, 'kang.dongwook');
    const ro = await openDoc(h, viewer, pid);
    expect(ro.readOnly).toBe(true);
    typeInto(ro.doc, ' 침입');
    await until(() => ro.closeReason !== null || !ro.provider.isAuthenticated, 5_000, 'ro close');
    await sleep(100);
    const after = await scrape('collab');
    expect(num(sample(after, 'libro_collab_documents_open'))).toBeGreaterThanOrEqual(1);
    expect(num(sample(after, 'libro_collab_connections'))).toBeGreaterThanOrEqual(1);
    expect(num(sample(after, 'libro_collab_document_size_bytes_count'))).toBeGreaterThan(
      num(sample(before, 'libro_collab_document_size_bytes_count')),
    );
    expect(
      num(sample(after, 'libro_collab_updates_rejected_total', { reason: 'read_only' })) -
        num(sample(before, 'libro_collab_updates_rejected_total', { reason: 'read_only' })),
    ).toBe(1);
    expect(after.get('libro_collab_store_conflicts_total')?.type).toBe('counter');
    editor.destroy();
    ro.destroy();
  });

  it('NFR-07 Worker 큐 길이·처리 시간·실패·dead (종류별, 모르는 종류는 other)', async () => {
    await h.conn.pool.query(`DELETE FROM jobs`);
    installJobQueueMetrics(h.conn.pool, ['m.ok', 'm.fail']);
    for (const type of ['m.ok', 'm.ok', 'm.fail', `zz-${uuidv7()}`])
      await h.conn.pool.query(`INSERT INTO jobs (id, type) VALUES ($1, $2)`, [uuidv7(), type]);
    await h.conn.pool.query(
      `INSERT INTO jobs (id, type, dead_at, attempts) VALUES ($1, 'm.fail', now(), 5)`,
      [uuidv7()],
    );
    await sleep(1_100); // 큐 질의 1초 캐시
    const q = await scrape('worker');
    expect(sample(q, 'libro_jobs_queued', { type: 'm.ok', state: 'ready' })).toBe(2);
    expect(sample(q, 'libro_jobs_queued', { type: 'm.fail', state: 'dead' })).toBe(1);
    expect(sample(q, 'libro_jobs_queued', { type: 'other', state: 'ready' })).toBe(1);
    expect(num(sample(q, 'libro_jobs_oldest_ready_seconds', { type: 'm.ok' }))).toBeGreaterThan(0);
    const blocking = h.conn.redis.duplicate();
    const r = new JobRunner({
      db: h.conn.db,
      blocking,
      logger: createLogger('worker', 'silent'),
      handlers: {
        'm.ok': async () => {},
        'm.fail': async () => Promise.reject(new Error('x')),
      },
    });
    await r.runBatch();
    blocking.disconnect();
    await sleep(1_100);
    const after = await scrape('worker');
    expect(sample(after, 'libro_job_duration_seconds_count', { type: 'm.ok', outcome: 'ok' })).toBe(
      2,
    );
    expect(sample(after, 'libro_jobs_failed_total', { type: 'm.fail', dead: 'false' })).toBe(1);
    expect(sample(after, 'libro_jobs_failed_total', { type: 'other', dead: 'false' })).toBe(1);
    expect(sample(after, 'libro_jobs_queued', { type: 'm.ok', state: 'ready' })).toBeUndefined();
    expect(sample(after, 'libro_jobs_queued', { type: 'm.fail', state: 'delayed' })).toBe(1);
    await h.conn.pool.query(`DELETE FROM jobs`);
  });

  it('NFR-07 어느 역할의 지표 라벨에도 UUID가 없다 (ID 대신 라우트 템플릿·묶은 값)', async () => {
    await a.api('GET', `/pages/${uuidv7()}/backlinks`);
    await a.api('GET', `/code/ports/5280/api/v1/pages/${uuidv7()}`);
    for (const role of ['api', 'gateway', 'collab', 'worker'] as const) {
      const f = await scrape(role);
      for (const fam of f.values())
        for (const s of fam.samples)
          for (const [k, v] of Object.entries(s.labels))
            expect(UUID.test(v), `${role} ${s.name} ${k}=${v}`).toBe(false);
      const routes = [...(f.get('libro_http_requests_total')?.samples ?? [])].map(
        (s) => s.labels.route!,
      );
      for (const route of routes) expect(route, role).toMatch(/^(\/[\w\-:.]*)*$|^unmatched$/);
    }
  });
});
