import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerRole } from '@libro/shared';
import type { Connections } from './connections.js';
import { liveness, readiness } from './health.js';
import { stripBasePath } from './base-path.js';

/**
 * gateway·collab·worker의 헬스 경로: /healthz (살아 있음), /readyz (DB·Redis).
 * base path 접두사가 붙어 와도 받는다. 처리했으면 true
 */
export async function handleOpsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  o: { role: ServerRole; version: string; conn: Connections; basePrefixes: string[] },
): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const path = stripBasePath(new URL(req.url ?? '/', 'http://x').pathname, o.basePrefixes).path;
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
