import type { Database } from '@libro/db';
import { sql } from 'drizzle-orm';
import type { Logger } from '../../common/infra/logger.js';
import { fullHolders, teamspaceOwners } from '../../common/permission/holders.js';
import type { PermissionService } from '../../common/permission/permission.service.js';
import type { Publisher } from '../../realtime/publisher/publisher.js';
import type { NotifyItem } from '../notifications/notify.js';
import { VERIFY_DUE_SOON_DAYS } from './verification.repo.js';
import { PROVISIONAL } from '@libro/shared';

/** VRF-02 검토 알림 시각 (KST 09:00 이후 첫 실행). D-VRF 잠정 */
export const REVIEW_NOTIFY_HOUR_KST = PROVISIONAL.reviewNotifyHourKst; // D-VRF03

const kstHour = (now: Date) => (now.getUTCHours() + 9) % 24;
/** 오늘(KST) 끝 = 내일 00:00 KST */
const kstTomorrow = (now: Date) => {
  const k = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(
    Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + 1) - 9 * 3_600_000,
  );
};

/**
 * 매일 09:00 KST(이후 실행마다 확인, notified_* 컬럼으로 한 번만): 만료 14일 전 review_due, 만료일 review_expired.
 * 받는 사람: 검증자(활성 + 페이지를 볼 수 있음), 아니면 full 보유자, 없으면 팀스페이스 소유자. 만료된 검증은 검색 필터에서 뺀다
 */
export async function reviewReminders(
  deps: { db: Database; perms: PermissionService; publisher: Publisher; logger: Logger },
  now = new Date(),
): Promise<{ due: number; expired: number }> {
  const { db, perms, publisher } = deps;
  await db.execute(sql`
    UPDATE search_docs s SET verified = false FROM page_verifications v
     WHERE v.workspace_id = s.workspace_id AND v.page_id = s.page_id AND s.verified AND v.expires_at IS NOT NULL AND v.expires_at <= ${now}`);
  if (kstHour(now) < REVIEW_NOTIFY_HOUR_KST) return { due: 0, expired: 0 };
  const end = kstTomorrow(now);
  // tenant-scope: 모든 워크스페이스를 도는 검토 알림 cron. 행마다 workspace_id를 들고 다닌다
  const { rows } = await db.execute<{
    page_id: string;
    workspace_id: string;
    verifier_id: string | null;
    expires_at: Date | string;
    teamspace_id: string | null;
    kind: 'due' | 'expired';
  }>(sql`
    SELECT v.page_id, v.workspace_id, v.verifier_id, v.expires_at, p.teamspace_id,
           CASE WHEN v.expires_at < ${end} THEN 'expired' ELSE 'due' END AS kind
      FROM page_verifications v JOIN pages p ON p.id = v.page_id AND p.deleted_at IS NULL
     WHERE v.expires_at IS NOT NULL
       AND ((v.expires_at < ${end} AND v.notified_due_at IS NULL)
         OR (v.expires_at >= ${end} AND v.expires_at < ${end}::timestamptz + make_interval(days => ${VERIFY_DUE_SOON_DAYS}) AND v.notified_14d_at IS NULL))
     LIMIT 1000`);
  let due = 0;
  let expired = 0;
  for (const r of rows) {
    const ws = r.workspace_id;
    let recipients: string[] = [];
    if (r.verifier_id) {
      const s = { userId: r.verifier_id, workspaceId: ws };
      if ((await perms.userActive(s)) && (await perms.pageRole(s, r.page_id)))
        recipients = [r.verifier_id];
    }
    if (!recipients.length) recipients = await fullHolders(db, perms, ws, r.page_id);
    if (!recipients.length) recipients = await teamspaceOwners(db, r.teamspace_id);
    const expiresAt = new Date(r.expires_at).toISOString();
    const type = r.kind === 'expired' ? 'review_expired' : 'review_due';
    await publisher.run(async (tx, ev) => {
      await tx.execute(
        r.kind === 'expired'
          ? sql`UPDATE page_verifications SET notified_due_at = now(), notified_14d_at = COALESCE(notified_14d_at, now()) WHERE workspace_id = ${ws} AND page_id = ${r.page_id}`
          : sql`UPDATE page_verifications SET notified_14d_at = now() WHERE workspace_id = ${ws} AND page_id = ${r.page_id}`,
      );
      const items: NotifyItem[] = recipients.map((u) => ({
        type,
        userId: u,
        pageId: r.page_id,
        actorId: null,
        data: { expiresAt },
      }));
      if (items.length) ev.job(ws, 'notify.direct', { items });
    });
    if (r.kind === 'expired') expired++;
    else due++;
  }
  return { due, expired };
}
