import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createDb, runMigrations, seed } from '@libro/db';
import { startPostgres } from '@libro/db/testing';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import WebSocket from 'ws';
import { loadConfig, type Config } from '../../src/config.js';
import { createConnections, type Connections } from '../../src/common/infra/connections.js';
import { createLogger } from '../../src/common/infra/logger.js';
import { createApiApp } from '../../src/roles/api.js';
import { createGatewayServer } from '../../src/roles/gateway.js';
import { createCollabServer } from '../../src/collab/server.js';
import { PermissionService } from '../../src/common/permission/permission.service.js';
import { Publisher } from '../../src/realtime/publisher/publisher.js';
import { createStorage } from '../../src/common/infra/providers.js';
import type { StorageProvider } from '@libro/providers';

// 통합 테스트 공용: Testcontainers PG(+pg_bigm) + Redis → 마이그레이션 → 시드 → API·Gateway·Collab (개발 DB와 무관)

export const PASSWORD = 'test-pass-1234';
export const ORIGIN = 'http://localhost:5273';
export const PROXIED = '/code/ports/5280/';
/** 09 §4.2 /metrics Bearer 토큰 (metrics.test.ts) */
export const METRICS_TOKEN = 'test-metrics-token-test-metrics-token-0123';

export interface Harness {
  config: Config;
  conn: Connections;
  app: NestFastifyApplication;
  gatewayUrl: string;
  gateway: Awaited<ReturnType<typeof createGatewayServer>>;
  collabUrl: string;
  collab: ReturnType<typeof createCollabServer>;
  perms: PermissionService;
  publisher: Publisher;
  storage: StorageProvider;
  workspaceId: string;
  close(): Promise<void>;
}

export const testEnv = (pgUrl: string, redisUrl: string): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test',
  LIBRO_LOG_LEVEL: 'silent',
  LIBRO_DATABASE_URL: pgUrl,
  LIBRO_REDIS_URL: redisUrl,
  LIBRO_JWT_SECRET: 'test-jwt-secret-test-jwt-secret-0123456789',
  LIBRO_INTERNAL_TOKEN: 'test-internal-token-test-internal-token-0123',
  LIBRO_DEV_LOGIN: 'true',
  LIBRO_WEB_ORIGIN: ORIGIN,
  LIBRO_BASE_PATH: '/',
  LIBRO_PROXIED_BASE_PATH: PROXIED,
  LIBRO_MAIL_DRIVER: 'memory',
  LIBRO_MAIL_ALLOWED_DOMAINS: 'sae-a.test',
  LIBRO_METRICS_TOKEN: METRICS_TOKEN,
});

const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.57';
const S3_KEYS = { accessKey: 'test-key', secretKey: 'test-secret-value' };

async function startStorage(): Promise<StartedTestContainer> {
  return new GenericContainer(SEAWEEDFS_IMAGE)
    .withCopyContentToContainer([
      {
        content: JSON.stringify({
          identities: [
            {
              name: 'test',
              credentials: [S3_KEYS],
              actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
            },
          ],
        }),
        target: '/etc/seaweedfs/s3.json',
      },
    ])
    .withCommand([
      'server',
      '-dir=/data',
      '-s3',
      '-s3.port=8333',
      '-s3.config=/etc/seaweedfs/s3.json',
      '-ip.bind=0.0.0.0',
    ])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
}

export async function startHarness(
  opts: {
    gateway?: { heartbeatMs?: number; catchUpMs?: number };
    collabDebounceMs?: number;
    storage?: boolean;
  } = {},
): Promise<Harness> {
  const [pg, redis, s3] = await Promise.all([
    startPostgres(),
    new GenericContainer('redis:7.4.7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
    opts.storage ? startStorage() : Promise.resolve(null),
  ]);
  const base = loadConfig({
    ...testEnv(pg.url, `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`),
    ...(s3
      ? {
          LIBRO_S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
          LIBRO_S3_BUCKET: 'libro-test',
          LIBRO_S3_ACCESS_KEY: S3_KEYS.accessKey,
          LIBRO_S3_SECRET_KEY: S3_KEYS.secretKey,
        }
      : { LIBRO_S3_ENDPOINT: 'http://127.0.0.1:1' }),
  });
  const conn = createConnections(base);
  await runMigrations(conn.pool);
  const seeded = await seed(createDb(conn.pool), { password: PASSWORD });
  const logger = createLogger('api', process.env.LIBRO_TEST_LOG ?? 'silent');
  // collab을 먼저 띄워 내부 명령 주소를 테스트 collab으로 맞춘다 (개발 서버 4203에 닿지 않게)
  const collab = createCollabServer({
    config: base,
    connections: conn,
    version: 'test',
    logger: createLogger('collab', 'silent'),
    debounceMs: opts.collabDebounceMs ?? 200,
    maxDebounceMs: 1_000,
  });
  await collab.start();
  await new Promise<void>((r) => collab.server.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => collab.internalServer.listen(0, '127.0.0.1', r));
  const cport = (collab.server.address() as AddressInfo).port;
  const iport = (collab.internalServer.address() as AddressInfo).port;
  const config: Config = { ...base, LIBRO_COLLAB_INTERNAL_URL: `http://127.0.0.1:${iport}` };
  const ctx = { config, connections: conn, version: 'test', logger };
  const app = await createApiApp(ctx);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const gateway = await createGatewayServer(
    { ...ctx, logger: createLogger('gateway', 'silent') },
    opts.gateway ?? {},
  );
  await new Promise<void>((r) => gateway.server.listen(0, '127.0.0.1', r));
  const storage = createStorage(config);
  if (s3)
    for (let i = 0; ; i++) {
      try {
        await storage.ensureBucket([ORIGIN]);
        break;
      } catch (err) {
        if (i > 60) throw err;
        await sleep(500);
      }
    }
  const gport = (gateway.server.address() as AddressInfo).port;
  return {
    config,
    conn,
    app,
    gateway,
    gatewayUrl: `ws://127.0.0.1:${gport}/rt`,
    collab,
    collabUrl: `ws://127.0.0.1:${cport}/collab`,
    perms: new PermissionService(conn.db, conn),
    publisher: new Publisher(conn.db, conn),
    storage,
    workspaceId: seeded.workspaceId,
    async close() {
      await collab.close().catch(() => {});
      await gateway.close().catch(() => {});
      await app.close();
      await conn.close();
      await Promise.all([(pg.container as StartedTestContainer).stop(), redis.stop(), s3?.stop()]);
    },
  };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
export interface Res<T = any> {
  status: number;
  body: T;
  headers: Record<string, string | number | string[] | undefined>;
  cookies: Array<{
    name: string;
    value: string;
    path?: string;
    httpOnly?: boolean;
    sameSite?: string;
  }>;
}

export function client(h: Harness, token?: string, extra: Record<string, string> = {}) {
  return async <T = any>(
    method: Method,
    url: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Res<T>> => {
    const r = await h.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method,
        url: url.startsWith('/code/') ? url : `/api/v1${url}`,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra, ...headers },
        ...(payload !== undefined ? { payload: payload as object } : {}),
      });
    let body: any;
    try {
      body = r.body ? r.json() : undefined;
    } catch {
      body = r.body;
    }
    return { status: r.statusCode, body, headers: r.headers, cookies: r.cookies as Res['cookies'] };
  };
}

export interface Session {
  token: string;
  userId: string;
  refreshCookie: string;
  api: ReturnType<typeof client>;
}

export async function login(
  h: Harness,
  handle: string,
  password = PASSWORD,
  ip?: string,
): Promise<Session> {
  const r = await client(h, undefined, ip ? { 'x-forwarded-for': ip } : {})('POST', '/auth/login', {
    email: `${handle}@sae-a.test`,
    password,
  });
  if (r.status !== 200)
    throw new Error(`login ${handle} failed: ${r.status} ${JSON.stringify(r.body)}`);
  const rt = r.cookies.find((c) => c.name === 'libro_rt')!;
  return {
    token: r.body.accessToken,
    userId: r.body.user.id,
    refreshCookie: `libro_rt=${rt.value}`,
    api: client(h, r.body.accessToken),
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function clearRateLimits(h: Harness) {
  const keys = await h.conn.redis.keys('rl:*');
  if (keys.length) await h.conn.redis.del(...keys);
}

export async function pageId(h: Harness, title: string): Promise<string> {
  const { rows } = await h.conn.pool.query('SELECT id FROM pages WHERE title = $1', [title]);
  if (!rows[0]) throw new Error(`page not found: ${title}`);
  return rows[0].id;
}

export async function userId(h: Harness, handle: string): Promise<string> {
  const { rows } = await h.conn.pool.query('SELECT id FROM users WHERE email = $1', [
    `${handle}@sae-a.test`,
  ]);
  return rows[0].id;
}

/** 테스트용 이벤트 WS 클라이언트: 받은 프레임을 모아 두고 조건을 기다린다 */
export async function connectRt(
  h: Harness,
  s: Session,
  query: Record<string, string> = {},
  opts: { autoPong?: boolean } = {},
) {
  const t = await s.api('POST', '/rt/tickets');
  if (t.status !== 200) throw new Error(`ticket ${t.status}`);
  const qs = new URLSearchParams({ ticket: t.body.ticket, ...query });
  const ws = new WebSocket(`${h.gatewayUrl}?${qs}`, { headers: { origin: ORIGIN } });
  const frames: any[] = [];
  ws.on('message', (d) => {
    const f = JSON.parse(d.toString());
    frames.push(f);
    if (f.t === 'ping' && opts.autoPong !== false) ws.send(JSON.stringify({ t: 'pong' }));
  });
  const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const waitFor = async <T = any>(pred: (f: any) => boolean, timeoutMs = 4_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = frames.find(pred);
      if (hit) return hit;
      if (Date.now() > deadline)
        throw new Error(
          `frame not received. got: ${JSON.stringify(frames.map((f) => f.type ?? f.t))}`,
        );
      await sleep(25);
    }
  };
  return {
    ws,
    frames,
    ticket: t.body.ticket as string,
    events: () => frames.filter((f) => f.t === 'ev'),
    waitFor,
    closed,
    send: (f: unknown) => ws.send(JSON.stringify(f)),
    close: () => ws.close(),
  };
}

/** 테스트용 공동 편집 클라이언트 (Node Hocuspocus provider) */
export async function openDoc(
  h: Harness,
  s: Session,
  pid: string,
  opts: { waitSync?: boolean } = {},
) {
  const { HocuspocusProvider } = await import('@hocuspocus/provider');
  const t = await s.api('POST', '/collab/tickets', { pageId: pid });
  if (t.status !== 200) throw new Error(`collab ticket ${t.status}`);
  const doc = new (await import('yjs')).Doc();
  const stateless: any[] = [];
  let authFailed: string | null = null;
  let closeReason: string | null = null;
  const provider = new HocuspocusProvider({
    url: h.collabUrl,
    name: t.body.documentName,
    token: t.body.ticket,
    document: doc,
    WebSocketPolyfill: WebSocket,
    onStateless: ({ payload }: { payload: string }) => stateless.push(JSON.parse(payload)),
    onAuthenticationFailed: ({ reason }: { reason: string }) => (authFailed = reason),
    onClose: ({ event }: { event: { reason?: string; code: number } }) =>
      (closeReason = event.reason ?? String(event.code)),
  } as any);
  if (opts.waitSync !== false) {
    const deadline = Date.now() + 5_000;
    while (!provider.isSynced) {
      if (authFailed) throw new Error(`auth failed: ${authFailed}`);
      if (Date.now() > deadline) throw new Error('collab sync timeout');
      await sleep(20);
    }
  }
  return {
    provider,
    doc,
    stateless,
    ticket: t.body.ticket as string,
    readOnly: t.body.readOnly as boolean,
    get authFailed() {
      return authFailed;
    },
    get closeReason() {
      return closeReason;
    },
    destroy: () => provider.destroy(),
  };
}

/** 조건이 참이 될 때까지 기다린다 */
export async function until(
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  label = 'condition',
) {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`${label} timeout`);
    await sleep(25);
  }
}
