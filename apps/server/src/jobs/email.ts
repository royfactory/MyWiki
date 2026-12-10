import type { Database } from '@libro/db';
import type { MailProvider } from '@libro/providers';
import {
  EMAIL_NOTIFICATION_TYPES,
  PROVISIONAL,
  WorkspaceSettings,
  type NotificationSettings,
  type NotificationType,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { Logger } from '../common/infra/logger.js';
import { uuidArray, type PermissionService } from '../common/permission/permission.service.js';

// NOTI-03 이메일 알림 (worker cron 1분). D-NOTI01: 10분 동안 안 읽으면 발송, 같은 사용자는 30분에 한 통

export const EMAIL_DELAY_MIN = PROVISIONAL.emailDelayMinutes;
export const EMAIL_BATCH_MIN = PROVISIONAL.emailBatchMinutes;

/** 사용자 설정 (없으면 워크스페이스 emailDefault: true → all, false → off) */
export function emailSetting(prefs: unknown, wsSettings: unknown): NotificationSettings['email'] {
  const v = (prefs as { notifications?: { email?: unknown } } | null)?.notifications?.email;
  if (v === 'off' || v === 'mentions' || v === 'all') return v;
  return WorkspaceSettings.parse(wsSettings ?? {}).emailDefault ? 'all' : 'off';
}

/**
 * 사용자가 정한 문자열(제목·요약)을 메일에 넣을 때: 길이를 자르고 링크로 인식되지 않게 한다 (NOTI-03).
 * `://`, `www.`, 도메인 모양의 점을 끊는다
 */
export function inertText(s: string, max = 200): string {
  return (
    s
      .replace(/[\r\n\t]+/g, ' ')
      .slice(0, max)
      .replace(/:\/\//g, ':/\u200B/')
      .replace(/\bwww\./gi, 'www\u200B.')
      .replace(/([a-z0-9-])\.([a-z]{2,})\b/gi, '$1\u200B.$2')
      // M2 보안 L-6: IP 주소, 비ASCII 문자 도메인, 전각·이데오그래픽 점(。．｡)
      .replace(/([\p{L}\p{N}])([.\u3002\uFF0E\uFF61])(?=[\p{L}\p{N}])/gu, '$1\u200B$2')
      .trim()
  );
}

const TEXT = {
  ko: {
    subject: (n: number) =>
      n === 1 ? '[세아리브로] 새 알림이 있습니다' : `[세아리브로] 새 알림 ${n}개`,
    intro: '읽지 않은 알림이 있습니다.',
    types: {
      mention: '회원님을 멘션했습니다',
      comment_reply: '회원님의 댓글에 답글을 남겼습니다',
      access_request: '페이지 접근을 요청했습니다',
      review_due: '검토 기한이 다가옵니다',
      review_expired: '검토 기한이 지났습니다',
    } as Record<string, string>,
    someone: '누군가',
    others: (n: number) => ` 외 ${n}명`,
    footer: '알림 설정은 세아리브로 > 설정 > 알림에서 바꿀 수 있습니다.',
  },
  en: {
    subject: (n: number) =>
      n === 1
        ? '[Sae-A Libro] You have a new notification'
        : `[Sae-A Libro] ${n} new notifications`,
    intro: 'You have unread notifications.',
    types: {
      mention: 'mentioned you',
      comment_reply: 'replied to your comment',
      access_request: 'requested access to a page',
      review_due: 'Review is due soon',
      review_expired: 'Review is overdue',
    } as Record<string, string>,
    someone: 'Someone',
    others: (n: number) => ` and ${n} others`,
    footer: 'Change notification settings in Sae-A Libro > Settings > Notifications.',
  },
};

type Candidate = {
  id: string;
  user_id: string;
  workspace_id: string;
  type: NotificationType;
  page_id: string | null;
  actor_ids: string[];
  data: { snippet?: string };
};

export interface EmailDeps {
  db: Database;
  perms: PermissionService;
  mail: MailProvider;
  logger: Logger;
  /** 앱 링크: `${config.publicAppUrl}p/<id>` (LIBRO_PUBLIC_APP_URL, QA2 N2) */
  appUrl: string;
}

/** 한 번 돌기. 보낸 메일 수 */
export async function sendEmailDigests(deps: EmailDeps): Promise<number> {
  const types = [...EMAIL_NOTIFICATION_TYPES] as string[];
  // M2 보안 L-2: 보내기 직전, 지워진 댓글로 만든 알림은 보내지 않는다
  // tenant-scope: 모든 워크스페이스를 도는 worker cron. 알림·댓글은 같은 워크스페이스끼리만 잇는다
  await deps.db.execute(sql`
    UPDATE notifications n SET emailed_at = now() FROM comments c
     WHERE c.id = n.comment_id AND c.workspace_id = n.workspace_id AND c.deleted_at IS NOT NULL AND n.emailed_at IS NULL AND n.read_at IS NULL`);
  // tenant-scope: 모든 워크스페이스를 도는 worker cron. 후보를 워크스페이스·사용자별로 묶고 이후 쿼리는 그 워크스페이스로 한정
  const { rows } = await deps.db.execute<Candidate>(sql`
    SELECT n.id, n.user_id, n.workspace_id, n.type, n.page_id, n.actor_ids, n.data FROM notifications n
     WHERE n.read_at IS NULL AND n.emailed_at IS NULL AND n.updated_at <= now() - make_interval(mins => ${EMAIL_DELAY_MIN})
       AND n.type = ANY(${`{${types.join(',')}}`}::text[])
     ORDER BY n.user_id, n.updated_at LIMIT 2000`);
  const byUser = new Map<string, Candidate[]>();
  for (const r of rows)
    byUser.set(`${r.workspace_id}:${r.user_id}`, [
      ...(byUser.get(`${r.workspace_id}:${r.user_id}`) ?? []),
      r,
    ]);
  let sent = 0;
  for (const [key, list] of byUser) {
    const [ws, userId] = key.split(':') as [string, string];
    const { rows: u } = await deps.db.execute<{
      email: string;
      locale: string | null;
      preferences: unknown;
      settings: unknown;
      active: boolean;
    }>(sql`
      SELECT u.email, u.locale, u.preferences, w.settings, (u.deactivated_at IS NULL AND m.deactivated_at IS NULL) AS active
        FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws} JOIN workspaces w ON w.id = ${ws}
       WHERE u.id = ${userId}`);
    const user = u[0];
    const skip = async (ids: string[]) => {
      if (ids.length)
        await deps.db.execute(
          sql`UPDATE notifications SET emailed_at = now() WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ids)})`,
        );
    };
    if (!user?.active) {
      await skip(list.map((l) => l.id));
      continue;
    }
    const setting = emailSetting(user.preferences, user.settings);
    const wanted = list.filter(
      (l) => setting === 'all' || (setting === 'mentions' && l.type === 'mention'),
    );
    await skip(list.filter((l) => !wanted.includes(l)).map((l) => l.id));
    if (!wanted.length) continue;
    // 30분 묶음: 마지막 메일 뒤 30분이 지나야 다음 메일
    const { rows: last } = await deps.db.execute<{ recent: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM email_digests WHERE user_id = ${userId} AND workspace_id = ${ws}
                     AND sent_at > now() - make_interval(mins => ${EMAIL_BATCH_MIN})) AS recent`);
    if (last[0]?.recent) continue;
    // 보내기 직전 권한 재확인 (볼 수 없게 된 페이지는 빼고 다시 보내지 않는다)
    const viewer = { userId, workspaceId: ws };
    const ok: Candidate[] = [];
    for (const n of wanted)
      if (!n.page_id || (await deps.perms.pageRole(viewer, n.page_id))) ok.push(n);
    await skip(wanted.filter((w) => !ok.includes(w)).map((w) => w.id));
    if (!ok.length) continue;
    const t = user.locale === 'en' ? TEXT.en : TEXT.ko;
    const pageIds = [...new Set(ok.map((o) => o.page_id).filter((x): x is string => !!x))];
    const titles = new Map(
      (
        await deps.db.execute<{ id: string; title: string }>(
          sql`SELECT id, title FROM pages WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(pageIds)})`,
        )
      ).rows.map((r) => [r.id, r.title]),
    );
    const actorIds = [...new Set(ok.flatMap((o) => o.actor_ids.slice(0, 1)))];
    const names = new Map(
      (
        await deps.db.execute<{ id: string; name: string }>(
          sql`SELECT id, name FROM users WHERE id = ANY(${uuidArray(actorIds)})`,
        )
      ).rows.map((r) => [r.id, r.name]),
    );
    const lines = ok.map((n) => {
      const who = n.actor_ids[0] ? inertText(names.get(n.actor_ids[0]) ?? t.someone, 80) : '';
      const more = n.actor_ids.length > 1 ? t.others(n.actor_ids.length - 1) : '';
      const title = n.page_id
        ? inertText(titles.get(n.page_id) || (user.locale === 'en' ? 'Untitled' : '제목 없음'), 200)
        : '';
      const what = t.types[n.type] ?? n.type;
      const snippet = n.data.snippet ? `\n  "${inertText(n.data.snippet, 200)}"` : '';
      const link = n.page_id ? `\n  ${deps.appUrl}p/${n.page_id}` : '';
      return `- ${who}${more} ${what}: ${title}${snippet}${link}`;
    });
    const text = `${t.intro}\n\n${lines.join('\n\n')}\n\n${t.footer}\n`;
    try {
      await deps.mail.send({ to: user.email, subject: t.subject(ok.length), text });
    } catch (err) {
      // 허용 도메인 밖이거나 주소가 잘못됨 → 다시 시도하지 않는다
      deps.logger.warn({ err, userId }, 'email: 보내지 못함');
      await skip(ok.map((o) => o.id));
      continue;
    }
    await deps.db.execute(
      sql`UPDATE notifications SET emailed_at = now() WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ok.map((o) => o.id))})`,
    );
    await deps.db.execute(
      sql`INSERT INTO email_digests (id, workspace_id, user_id, notification_ids) VALUES (${uuidv7()}, ${ws}, ${userId}, ${uuidArray(ok.map((o) => o.id))})`,
    );
    sent++;
  }
  return sent;
}
