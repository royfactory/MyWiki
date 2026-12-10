import { lifecycle } from './lifecycle.js';
const withTimeout = (p, ms) => Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref()),
]);
/** /readyz: DB·Redis 연결 확인 (04 §11.4). 종료 중이면 degraded */
export async function readiness(role, version, conn) {
    const [pg, redis] = await Promise.all([
        withTimeout(conn.pool.query('SELECT 1'), 2_000).then(() => 'up', () => 'down'),
        withTimeout(conn.redis.ping(), 2_000).then(() => 'up', () => 'down'),
    ]);
    const ok = pg === 'up' && redis === 'up' && !lifecycle.draining;
    return { status: ok ? 'ok' : 'degraded', role, version, checks: { postgres: pg, redis } };
}
export const liveness = (role, version) => ({
    status: 'ok',
    role,
    version,
    checks: {},
});
//# sourceMappingURL=health.js.map