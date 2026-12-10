import { createDb, type Database } from '@libro/db';
import pg from 'pg';
import { Redis } from 'ioredis';
import type { Config } from '../../config.js';
import { redisErrors } from '../metrics/metrics.js';

export interface Connections {
  pool: pg.Pool;
  db: Database;
  redis: Redis;
  close(): Promise<void>;
}

export function createConnections(
  config: Pick<Config, 'LIBRO_DATABASE_URL' | 'LIBRO_REDIS_URL'>,
  opts: { poolMax?: number } = {},
): Connections {
  const pool = new pg.Pool({
    connectionString: config.LIBRO_DATABASE_URL,
    max: opts.poolMax ?? 10,
  });
  // 유휴 연결이 끊겨도 프로세스가 죽지 않게 한다 (다음 쿼리에서 다시 연결)
  pool.on('error', () => {});
  const redis = new Redis(config.LIBRO_REDIS_URL, { maxRetriesPerRequest: 2 });
  redis.on('error', () => redisErrors.inc({ client: 'main' }));
  return {
    pool,
    db: createDb(pool),
    redis,
    async close() {
      await Promise.allSettled([pool.end(), redis.quit()]);
    },
  };
}
