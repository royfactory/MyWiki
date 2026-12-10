import { TIMINGS } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { purgeExpiredTrash } from '../modules/trash/purge.js';
import { reviewReminders } from '../modules/verifications/review-cron.js';
import { versionTick } from '../modules/versions/snapshot.js';
/** 작업 이름별 advisory lock 키 (hashtext) — 다른 worker가 돌리는 중이면 건너뛴다 */
export async function withCronLock(pool, name, fn) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok', [`libro-cron:${name}`]);
        if (!rows[0]?.ok) {
            await client.query('ROLLBACK');
            return undefined;
        }
        try {
            return await fn();
        }
        finally {
            await client.query('COMMIT').catch(() => { });
        }
    }
    finally {
        client.release();
    }
}
export class CronScheduler {
    o;
    timers = [];
    inFlight = new Set();
    stopped = false;
    constructor(o) {
        this.o = o;
    }
    start(tasks) {
        for (const t of tasks) {
            let running = false;
            this.timers.push(setInterval(() => {
                if (running || this.stopped)
                    return;
                running = true;
                const p = withCronLock(this.o.pool, t.name, t.run)
                    .then(() => undefined)
                    .catch((err) => this.o.logger.error({ err, task: t.name }, 'cron failed'))
                    .finally(() => {
                    running = false;
                    this.inFlight.delete(p);
                });
                this.inFlight.add(p);
            }, t.everyMs));
        }
    }
    async stop() {
        this.stopped = true;
        this.timers.forEach(clearInterval);
        await Promise.allSettled([...this.inFlight]);
    }
}
/** 기반 단계 cron: 이벤트 보관(48시간), 만료 세션 정리. 나머지(휴지통·검토·이메일 묶음 …)는 해당 마일스톤에서 추가 */
export function baseCronTasks(pool) {
    return [
        {
            name: 'events-retention',
            everyMs: 60 * 60_000,
            run: () => pool.query(`DELETE FROM events WHERE created_at < now() - make_interval(secs => $1)`, [
                TIMINGS.eventRetentionMs / 1000,
            ]),
        },
        {
            name: 'sessions-cleanup',
            everyMs: 60 * 60_000,
            run: () => pool.query(`DELETE FROM sessions WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days') OR expires_at < now() - interval '7 days'`),
        },
    ];
}
/** 05 §4: 90일 지나고 읽은 알림 삭제 (NOTI-01) */
export const NOTIFICATION_RETENTION_DAYS = 90;
/** M3 cron (04 §8.11): 버전 유휴·주기 스냅샷, 휴지통 영구 삭제, 알림 정리, 검토 기한 알림 */
export function m3CronTasks(d) {
    return [
        { name: 'version-tick', everyMs: 60_000, run: () => versionTick(d.db, d.redis) },
        { name: 'trash-purge', everyMs: 60 * 60_000, run: () => purgeExpiredTrash(d) },
        {
            name: 'notifications-cleanup',
            everyMs: 60 * 60_000,
            run: () => d.db.execute(sql `DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < now() - make_interval(days => ${NOTIFICATION_RETENTION_DAYS})`),
        },
        // 매일 09:00 KST 이후 첫 실행에서 보낸다 (notified_* 컬럼으로 한 번만)
        { name: 'review-reminders', everyMs: 10 * 60_000, run: () => reviewReminders(d) },
    ];
}
//# sourceMappingURL=cron.js.map