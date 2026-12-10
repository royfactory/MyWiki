import { createHash, timingSafeEqual } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { ServerRole } from '@libro/shared';
import type pg from 'pg';
import { Counter, Gauge, Histogram, Registry } from './registry.js';

/**
 * 세아리브로 운영 지표 (09 §4.2, 04 §11.4). 이름은 `libro_` 접두사, 시간은 초, 크기는 바이트.
 * 라벨에는 ID를 넣지 않는다: 경로는 라우트 템플릿(`/api/v1/pages/:id`), 상태는 묶음(`2xx`), 작업은 종류(type).
 * 알림 규칙은 `infra/monitoring/alerts.yml`, 표는 09 §4.3.
 */
export const registry = new Registry();

// ── 공통 (모든 역할) ─────────────────────────────────
export const buildInfo = registry.register(
  new Gauge({
    name: 'libro_build_info',
    help: '역할·버전 (값은 항상 1)',
    labels: ['role', 'version'],
  }),
);
export const processMemory = registry.register(
  new Gauge({
    name: 'libro_process_memory_bytes',
    help: '프로세스 메모리 (type: rss·heap_used·heap_total·external)',
    labels: ['type'],
    collect: () => {
      const m = process.memoryUsage();
      return [
        [{ type: 'rss' }, m.rss],
        [{ type: 'heap_used' }, m.heapUsed],
        [{ type: 'heap_total' }, m.heapTotal],
        [{ type: 'external' }, m.external],
      ];
    },
  }),
);
export const processCpu = registry.register(
  new Gauge({
    name: 'libro_process_cpu_seconds_total',
    help: '사용한 CPU 시간 (user+system)',
    asCounter: true,
    collect: () => {
      const c = process.cpuUsage();
      return [[{}, (c.user + c.system) / 1e6]];
    },
  }),
);
export const processStart = registry.register(
  new Gauge({
    name: 'libro_process_start_time_seconds',
    help: '프로세스 시작 시각 (유닉스 초)',
    collect: () => [[{}, Math.round(Date.now() / 1000 - process.uptime())]],
  }),
);
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
let loopDelayOn = false;
export const eventLoopDelay = registry.register(
  new Gauge({
    name: 'libro_nodejs_eventloop_delay_seconds',
    help: '이벤트 루프 지연 (직전 긁기 이후, stat: p50·p99·max)',
    labels: ['stat'],
    collect: () => {
      if (!loopDelayOn || loopDelay.count === 0) return [];
      const rows: Array<[Record<string, string>, number]> = [
        [{ stat: 'p50' }, loopDelay.percentile(50) / 1e9],
        [{ stat: 'p99' }, loopDelay.percentile(99) / 1e9],
        [{ stat: 'max' }, loopDelay.max / 1e9],
      ];
      loopDelay.reset();
      return rows;
    },
  }),
);
export const dbPool = registry.register(
  new Gauge({
    name: 'libro_db_pool_connections',
    help: 'PostgreSQL 연결 풀 (state: total·idle·waiting·max). waiting > 0이 이어지면 풀 부족',
    labels: ['state'],
  }),
);
export const redisErrors = registry.register(
  new Counter({
    name: 'libro_redis_errors_total',
    help: 'Redis 연결 오류 이벤트 (client: main·subscriber·blocking)',
    labels: ['client'],
  }),
);
export const eventPublishFailures = registry.register(
  new Counter({
    name: 'libro_event_publish_failures_total',
    help: '커밋 후 PUBLISH 실패 (events에는 남고 Gateway가 DB에서 메운다)',
  }),
);

// ── API ─────────────────────────────────────────────
export const httpRequests = registry.register(
  new Counter({
    name: 'libro_http_requests_total',
    help: 'HTTP 요청 수 (method, route = 라우트 템플릿, status = 2xx·3xx·4xx·5xx)',
    labels: ['method', 'route', 'status'],
  }),
);
export const httpDuration = registry.register(
  new Histogram({
    name: 'libro_http_request_duration_seconds',
    help: 'HTTP 응답 시간 (method, route, status)',
    labels: ['method', 'route', 'status'],
  }),
);
export const searchDuration = registry.register(
  new Histogram({
    name: 'libro_search_duration_seconds',
    help: '검색 처리 시간 (kind: quick·full, NFR-04)',
    labels: ['kind'],
  }),
);

// ── Gateway ─────────────────────────────────────────
export const gatewayConnections = registry.register(
  new Gauge({ name: 'libro_gateway_connections', help: '열린 이벤트 WebSocket 연결 수' }),
);
export const gatewayConnectionsOpened = registry.register(
  new Counter({ name: 'libro_gateway_connections_opened_total', help: '열린 이벤트 연결 누계' }),
);
export const gatewayUpgradesRejected = registry.register(
  new Counter({
    name: 'libro_gateway_upgrades_rejected_total',
    help: '거절한 WebSocket 업그레이드 (status: 401·403·404·503)',
    labels: ['status'],
  }),
);
export const gatewayDeliveryDuration = registry.register(
  new Histogram({
    name: 'libro_gateway_event_delivery_seconds',
    help: '이벤트 발생(커밋 직전 시각) → 받는 사람 전송까지 (실시간 경로만, 재전송 제외)',
  }),
);
export const gatewayReplayed = registry.register(
  new Counter({
    name: 'libro_gateway_events_replayed_total',
    help: 'DB에서 다시 읽어 보낸 이벤트 (reason: cursor 재연결·gap seq 구멍·catchup 주기 확인)',
    labels: ['reason'],
  }),
);
export const gatewayResyncs = registry.register(
  new Counter({
    name: 'libro_gateway_resyncs_total',
    help: 'resync_required를 보낸 수 (커서가 보관 범위 밖·서버보다 앞섬)',
  }),
);

// ── Collab ──────────────────────────────────────────
export const collabDocuments = registry.register(
  new Gauge({ name: 'libro_collab_documents_open', help: '메모리에 열린 문서 수' }),
);
export const collabConnections = registry.register(
  new Gauge({ name: 'libro_collab_connections', help: '공동 편집 연결 수' }),
);
export const collabStoreDuration = registry.register(
  new Histogram({
    name: 'libro_collab_store_duration_seconds',
    help: '문서 저장 시간 (정화·파생 추출·트랜잭션, outcome: ok·error)',
    labels: ['outcome'],
  }),
);
export const collabStoreFailures = registry.register(
  new Counter({
    name: 'libro_collab_store_failures_total',
    help: '저장 실패 (문서는 메모리에 남고 다음 저장에서 다시)',
  }),
);
export const collabStoreConflicts = registry.register(
  new Counter({
    name: 'libro_collab_store_conflicts_total',
    help: 'doc_version 낙관적 잠금 충돌 → DB 상태 merge 후 재시도',
  }),
);
export const collabDocumentSize = registry.register(
  new Histogram({
    name: 'libro_collab_document_size_bytes',
    help: '저장한 문서(Y.Doc 상태) 크기 (COL-06 경고 5MB·상한 10MB)',
    buckets: [
      1_024, 10_240, 102_400, 512_000, 1_048_576, 2_097_152, 5_242_880, 10_485_760, 20_971_520,
    ],
  }),
);
export const collabUpdatesRejected = registry.register(
  new Counter({
    name: 'libro_collab_updates_rejected_total',
    help: '거부한 업데이트 (reason: read_only·too_large·forbidden) — 연결을 끊는다',
    labels: ['reason'],
  }),
);

// ── Worker ──────────────────────────────────────────
export const jobsQueued = registry.register(
  new Gauge({
    name: 'libro_jobs_queued',
    help: 'jobs 행 수 (type, state: ready 지금 실행 가능·delayed 재시도 대기·running 잠김·dead 포기)',
    labels: ['type', 'state'],
  }),
);
export const jobsOldestReady = registry.register(
  new Gauge({
    name: 'libro_jobs_oldest_ready_seconds',
    help: '실행 가능한데 아직 안 가져간 가장 오래된 작업의 대기 시간 (type)',
    labels: ['type'],
  }),
);
export const jobDuration = registry.register(
  new Histogram({
    name: 'libro_job_duration_seconds',
    help: '작업 처리 시간 (type, outcome: ok·error)',
    labels: ['type', 'outcome'],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
  }),
);
export const jobsFailed = registry.register(
  new Counter({
    name: 'libro_jobs_failed_total',
    help: '실패한 작업 시도 (type, dead: true면 5회째 실패로 포기)',
    labels: ['type', 'dead'],
  }),
);
export const cronFailures = registry.register(
  new Counter({
    name: 'libro_cron_failures_total',
    help: '주기 작업 실패 (task)',
    labels: ['task'],
  }),
);

// ── 도우미 ──────────────────────────────────────────
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
export const methodLabel = (m: string) =>
  METHODS.has(m.toUpperCase()) ? m.toUpperCase() : 'OTHER';
export const statusLabel = (code: number) =>
  code >= 100 && code < 600 ? `${Math.floor(code / 100)}xx` : 'other';
/** 라우트 템플릿만. 맞는 경로가 없으면(404) `unmatched` — 실제 URL은 절대 넣지 않는다 */
export const routeLabel = (template: string | undefined) => template || 'unmatched';

export function observeHttp(
  method: string,
  routeTemplate: string | undefined,
  statusCode: number,
  ms: number,
) {
  const labels = {
    method: methodLabel(method),
    route: routeLabel(routeTemplate),
    status: statusLabel(statusCode),
  };
  httpRequests.inc(labels);
  httpDuration.observe(labels, ms / 1000);
}

/** 검색 질의 시간 (권한 필터 포함 SQL, 결과 요약 제외) */
export async function timeSearch<T>(kind: 'quick' | 'full', p: Promise<T>): Promise<T> {
  const done = searchDuration.startTimer({ kind });
  try {
    return await p;
  } finally {
    done();
  }
}

/** 작업 종류는 등록된 핸들러 이름만 라벨로, 나머지는 `other` */
export const jobTypeLabel = (type: string, known: ReadonlySet<string>) =>
  known.has(type) ? type : 'other';

/** 역할 공통 수집기 (역할을 만들 때 한 번) */
export function installRoleMetrics(role: ServerRole, version: string, pool: pg.Pool) {
  buildInfo.set({ role, version }, 1);
  if (!loopDelayOn) {
    loopDelay.enable();
    loopDelayOn = true;
  }
  dbPool.setCollector(() => [
    [{ state: 'total' }, pool.totalCount],
    [{ state: 'idle' }, pool.idleCount],
    [{ state: 'waiting' }, pool.waitingCount],
    [{ state: 'max' }, (pool as unknown as { options: { max?: number } }).options.max ?? 10],
  ]);
}

/** worker: jobs 큐 길이·dead 수 (긁을 때 SQL 한 번, 2초 제한. 테넌트 무관 운영 집계) */
export function installJobQueueMetrics(pool: pg.Pool, knownTypes: Iterable<string>) {
  const known = new Set(knownTypes);
  type Row = { type: string; state: string; n: number; oldest: number | null };
  // 두 게이지가 한 번 긁기에서 같은 결과를 쓴다 (1초 캐시)
  let cached: { at: number; rows: Promise<Row[]> } | null = null;
  const query = () => {
    if (cached && Date.now() - cached.at < 1_000) return cached.rows;
    const rows = pool
      .query<{ type: string; state: string; n: string; oldest: string | null }>({
        text: `SELECT type,
                      CASE WHEN dead_at IS NOT NULL THEN 'dead'
                           WHEN locked_at IS NOT NULL THEN 'running'
                           WHEN run_at <= now() THEN 'ready'
                           ELSE 'delayed' END AS state,
                      count(*) AS n,
                      extract(epoch FROM now() - min(run_at)) AS oldest
                 FROM jobs GROUP BY 1, 2`,
        query_timeout: 2_000,
      } as pg.QueryConfig)
      .then((r) =>
        r.rows.map((x) => ({
          type: x.type,
          state: x.state,
          n: Number(x.n),
          oldest: x.oldest === null ? null : Number(x.oldest),
        })),
      );
    cached = { at: Date.now(), rows };
    rows.catch(() => (cached = null));
    return rows;
  };
  jobsQueued.setCollector(async () => {
    const sums = new Map<string, number>();
    for (const r of await query()) {
      const k = `${jobTypeLabel(r.type, known)}\u0000${r.state}`;
      sums.set(k, (sums.get(k) ?? 0) + r.n);
    }
    return [...sums].map(([k, n]) => {
      const [type, state] = k.split('\u0000') as [string, string];
      return [{ type, state }, n];
    });
  });
  jobsOldestReady.setCollector(async () => {
    const max = new Map<string, number>();
    for (const r of await query())
      if (r.state === 'ready' && r.oldest !== null) {
        const t = jobTypeLabel(r.type, known);
        max.set(t, Math.max(max.get(t) ?? 0, r.oldest));
      }
    return [...max].map(([type, v]) => [{ type }, v]);
  });
}

/**
 * `/metrics` 접근 (09 §4.2): `Authorization: Bearer <LIBRO_METRICS_TOKEN>`만. 토큰이 비면 끈다(언제나 false → 404).
 * 길이가 달라도 비교 시간이 같도록 해시끼리 비교한다
 */
export function metricsAuthorized(header: string | undefined, token: string | undefined): boolean {
  if (!token || !header || !/^Bearer /i.test(header)) return false;
  const a = createHash('sha256').update(header.slice(7).trim()).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

export { METRICS_CONTENT_TYPE } from './registry.js';
