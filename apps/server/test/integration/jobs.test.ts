import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { createLogger } from '../../src/common/infra/logger.js';
import { JobRunner, MAX_ATTEMPTS } from '../../src/jobs/runner.js';
import { startHarness, until, type Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 240_000);
afterAll(async () => h?.close());

describe('04 §2 jobs 러너 (SKIP LOCKED)', () => {
  it('NOTI-03 여러 worker가 동시에 돌아도 작업은 한 번씩만 처리된다', async () => {
    const ids = Array.from({ length: 40 }, () => uuidv7());
    for (const id of ids)
      await h.conn.pool.query(`INSERT INTO jobs (id, type, payload) VALUES ($1, 'count', $2)`, [
        id,
        { id },
      ]);
    const seen: string[] = [];
    const mk = () =>
      new JobRunner({
        db: h.conn.db,
        blocking: h.conn.redis.duplicate(),
        logger: createLogger('worker', 'silent'),
        handlers: { count: async (j) => void seen.push(j.payload.id as string) },
      });
    const [r1, r2, r3] = [mk(), mk(), mk()];
    await Promise.all([r1.runBatch(100), r2.runBatch(100), r3.runBatch(100)]);
    expect(seen.sort()).toEqual([...ids].sort());
    expect(
      (await h.conn.pool.query(`SELECT count(*)::int n FROM jobs WHERE type='count'`)).rows[0].n,
    ).toBe(0);
  });
  it('NOTI-03 실패하면 백오프로 다시 시도하고, 최대 횟수를 넘으면 dead_at', async () => {
    const id = uuidv7();
    await h.conn.pool.query(`INSERT INTO jobs (id, type) VALUES ($1, 'boom')`, [id]);
    const r = new JobRunner({
      db: h.conn.db,
      blocking: h.conn.redis.duplicate(),
      logger: createLogger('worker', 'silent'),
      handlers: { boom: async () => Promise.reject(new Error('fail')) },
    });
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await h.conn.pool.query(`UPDATE jobs SET run_at = now() WHERE id = $1`, [id]);
      await r.runBatch();
    }
    const row = (
      await h.conn.pool.query(`SELECT attempts, dead_at, last_error FROM jobs WHERE id = $1`, [id])
    ).rows[0];
    expect(row.attempts).toBe(MAX_ATTEMPTS);
    expect(row.dead_at).not.toBeNull();
    expect(row.last_error).toBe('fail');
    expect(await r.runBatch()).toBe(0);
  });
  it('RT-03 Publisher가 기록한 작업은 커밋 후 worker를 깨워 처리된다', async () => {
    let done = false;
    const r = new JobRunner({
      db: h.conn.db,
      blocking: h.conn.redis.duplicate(),
      logger: createLogger('worker', 'silent'),
      handlers: { ping: async () => void (done = true) },
      pollMs: 10_000,
    });
    r.start();
    await new Promise((res) => setTimeout(res, 100));
    await h.publisher.run(async (_tx, ev) => ev.job(h.workspaceId, 'ping', {}));
    await until(() => done, 3_000, 'job woke');
    await r.stop();
  });
});
