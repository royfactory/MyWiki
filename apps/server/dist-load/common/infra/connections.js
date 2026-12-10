import { createDb } from '@libro/db';
import pg from 'pg';
import { Redis } from 'ioredis';
export function createConnections(config, opts = {}) {
    const pool = new pg.Pool({
        connectionString: config.LIBRO_DATABASE_URL,
        max: opts.poolMax ?? 10,
    });
    // 유휴 연결이 끊겨도 프로세스가 죽지 않게 한다 (다음 쿼리에서 다시 연결)
    pool.on('error', () => { });
    const redis = new Redis(config.LIBRO_REDIS_URL, { maxRetriesPerRequest: 2 });
    redis.on('error', () => { });
    return {
        pool,
        db: createDb(pool),
        redis,
        async close() {
            await Promise.allSettled([pool.end(), redis.quit()]);
        },
    };
}
//# sourceMappingURL=connections.js.map