import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerRole } from '@libro/shared';
import type { Connections } from './connections.js';
import { liveness, readiness } from './health.js';
import { stripBasePath } from './base-path.js';
import { METRICS_CONTENT_TYPE, metricsAuthorized, registry } from '../metrics/metrics.js';

/**
 * gateway·collab·worker의 운영 경로: /healthz (살아 있음), /readyz (DB·Redis), /metrics (09 §4.2).
 * 헬스는 base path 접두사가 붙어 와도 받는다. /metrics는 포트 바로 아래 `/metrics`만, `Bearer LIBRO_METRICS_TOKEN`이
 * 맞을 때만 (토큰이 비었거나 틀리면 404 — 있는지 드러내지 않는다). 처리했으면 true
 */
export async function handleOpsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  o: {
    role: ServerRole;
    version: string;
    conn: Connections;
    basePrefixes: string[];
    metricsToken?: string | undefined;
  },
): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const pathname = new URL(req.url ?? '/', 'http://x').pathname;
  if (pathname === '/metrics') {
    if (!metricsAuthorized(req.headers.authorization, o.metricsToken)) return false;
    const text = await registry.render();
    res.writeHead(200, { 'content-type': METRICS_CONTENT_TYPE, 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : text);
    return true;
  }
  const path = stripBasePath(pathname, o.basePrefixes).path;
  if (path !== '/healthz' && path !== '/readyz') return false;
  const body =
    path === '/healthz' ? liveness(o.role, o.version) : await readiness(o.role, o.version, o.conn);
  res.writeHead(body.status === 'ok' ? 200 : 503, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
  return true;
}
