import { hostname } from 'node:os';
import type { Database } from '@libro/db';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Logger } from '../common/infra/logger.js';
import { JOBS_WAKE_KEY } from '../realtime/publisher/publisher.js';
import { jobDuration, jobsFailed, jobTypeLabel, redisErrors } from '../common/metrics/metrics.js';

// 04 §2 jobs 아웃박스 러너. `SELECT … FOR UPDATE SKIP LOCKED`로 여러 worker가 겹치지 않게 하나씩 가져간다.
// 성공하면 행을 지우고, 실패하면 지수 백오프로 다시, MAX_ATTEMPTS를 넘으면 dead_at.

export interface JobRow {
  id: string;
  workspaceId: string | null;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
}
export type JobHandler = (job: JobRow) => Promise<void>;

export const MAX_ATTEMPTS = 5;
/** 잠근 뒤 이 시간이 지나도 끝나지 않으면(worker가 죽음) 다시 가져갈 수 있다 */
export const LOCK_TIMEOUT_SEC = 300;

export class JobRunner {
  private stopping = false;
  private loop?: Promise<void>;
  private active = 0;
  readonly workerId = `${hostname()}:${process.pid}`;

  constructor(
    private readonly o: {
      db: Database;
      /** BRPOP 전용 연결 (블로킹) */
      blocking: Redis;
      handlers: Record<string, JobHandler>;
      logger: Logger;
      pollMs?: number;
    },
  ) {
    this.known = new Set(Object.keys(o.handlers));
    o.blocking.on('error', () => redisErrors.inc({ client: 'blocking' }));
  }
  private readonly known: ReadonlySet<string>;

  get idle() {
    return this.active === 0;
  }

  start() {
    this.loop = (async () => {
      while (!this.stopping) {
        let n = 0;
        try {
          n = await this.runBatch();
        } catch (err) {
          this.o.logger.error({ err }, 'jobs: batch failed');
        }
        if (n === 0 && !this.stopping)
          await this.o.blocking
            .brpop(JOBS_WAKE_KEY, (this.o.pollMs ?? 1_000) / 1000)
            .catch(() => null);
      }
    })();
  }

  async stop() {
    this.stopping = true;
    this.o.blocking.disconnect();
    await this.loop;
  }

  /** 지금 실행할 수 있는 작업을 하나씩 처리한다. 처리한 개수 */
  async runBatch(max = 20): Promise<number> {
    let n = 0;
    while (n < max && !this.stopping) {
      const job = await this.claim();
      if (!job) break;
      n++;
      this.active++;
      const done = jobDuration.startTimer({ type: jobTypeLabel(job.type, this.known) });
      try {
        const handler = this.o.handlers[job.type];
        if (!handler) throw new Error(`핸들러 없음: ${job.type}`);
        await handler(job);
        // tenant-scope: jobs 큐 (워크스페이스와 무관한 작업도 있다, 잠근 행 ID로만)
        await this.o.db.execute(sql`DELETE FROM jobs WHERE id = ${job.id}`);
        done({ outcome: 'ok' });
      } catch (err) {
        done({ outcome: 'error' });
        const attempts = job.attempts + 1;
        const dead = attempts >= MAX_ATTEMPTS;
        jobsFailed.inc({ type: jobTypeLabel(job.type, this.known), dead });
        this.o.logger.warn({ err, jobId: job.id, type: job.type, attempts, dead }, 'jobs: failed');
        // tenant-scope: jobs 큐 (잠근 행 ID로만)
        await this.o.db.execute(sql`
          UPDATE jobs SET attempts = ${attempts}, locked_at = NULL, locked_by = NULL,
                 last_error = ${String((err as Error)?.message ?? err).slice(0, 2000)},
                 run_at = now() + make_interval(secs => ${Math.min(3600, 2 ** attempts * 5)}),
                 dead_at = ${dead ? sql`now()` : sql`NULL`}
           WHERE id = ${job.id}`);
      } finally {
        this.active--;
      }
    }
    return n;
  }

  private async claim(): Promise<JobRow | null> {
    // tenant-scope: jobs 큐 전체에서 다음 작업을 잠근다 (SKIP LOCKED, 운영 큐)
    const { rows } = await this.o.db.execute<{
      id: string;
      workspace_id: string | null;
      type: string;
      payload: Record<string, unknown>;
      attempts: number;
    }>(sql`
      UPDATE jobs SET locked_at = now(), locked_by = ${this.workerId}
       WHERE id = (
         SELECT id FROM jobs
          WHERE dead_at IS NULL AND run_at <= now()
            AND (locked_at IS NULL OR locked_at < now() - make_interval(secs => ${LOCK_TIMEOUT_SEC}))
          ORDER BY run_at
          FOR UPDATE SKIP LOCKED
          LIMIT 1)
      RETURNING id, workspace_id, type, payload, attempts`);
    const r = rows[0];
    return r
      ? {
          id: r.id,
          workspaceId: r.workspace_id,
          type: r.type,
          payload: r.payload,
          attempts: r.attempts,
        }
      : null;
  }
}
