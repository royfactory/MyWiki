import type { HealthResponse, ServerRole } from '@libro/shared';
import type { Connections } from './connections.js';
import { lifecycle } from './lifecycle.js';

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([
    p,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref()),
  ]);

/** /readyz: DB·Redis 연결 확인 (04 §11.4). 종료 중이면 degraded */
export async function readiness(
  role: ServerRole,
  version: string,
  conn: Connections,
): Promise<HealthResponse> {
  const [pg, redis] = await Promise.all([
    withTimeout(conn.pool.query('SELECT 1'), 2_000).then(
      () => 'up' as const,
      () => 'down' as const,
    ),
    withTimeout(conn.redis.ping(), 2_000).then(
      () => 'up' as const,
      () => 'down' as const,
    ),
  ]);
  const ok = pg === 'up' && redis === 'up' && !lifecycle.draining;
  return { status: ok ? 'ok' : 'degraded', role, version, checks: { postgres: pg, redis } };
}

export const liveness = (role: ServerRole, version: string): HealthResponse => ({
  status: 'ok',
  role,
  version,
  checks: {},
});
