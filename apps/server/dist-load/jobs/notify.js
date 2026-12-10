import { splitText } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { autoFollow, deliverNotifications, firstMentionInSession, snippetOf, takeMentionBudget, } from '../modules/notifications/notify.js';
/**
 * LINK-01 문서 사람 멘션: 저장 트랜잭션이 새로 생긴 (사람, 블록)만 넘긴다.
 * 볼 수 없는 사람은 알림 없음, 같은 편집 세션에서 같은 사람은 한 번, 멘션된 사람은 자동 팔로우
 */
export function mentionHandler(deps) {
    return async (job) => {
        const ws = job.workspaceId;
        const p = job.payload;
        const { rows } = await deps.db.execute(sql `SELECT text_content FROM page_documents WHERE page_id = ${p.pageId} AND workspace_id = ${ws}`);
        const split = splitText(rows[0]?.text_content ?? '');
        const blockText = (bid) => {
            const i = split.blockIds.indexOf(bid);
            return i < 0 ? '' : (split.bodyText.split('\n')[i] ?? '');
        };
        const items = [];
        const seen = new Set();
        for (const m of p.mentions) {
            const actorId = m.actorId !== undefined ? m.actorId : p.actorId;
            if (seen.has(m.userId) || m.userId === actorId)
                continue;
            seen.add(m.userId);
            if (!(await deps.perms.pageRole({ userId: m.userId, workspaceId: ws }, p.pageId)))
                continue;
            if (!(await firstMentionInSession(deps.redis, p.pageId, m.userId, actorId ?? 'unknown')))
                continue;
            if (actorId && (await takeMentionBudget(deps.redis, actorId, 1)) < 1)
                continue;
            await autoFollow(deps.db, ws, p.pageId, [m.userId], 'mentioned');
            items.push({
                type: 'mention',
                userId: m.userId,
                pageId: p.pageId,
                actorId,
                data: { snippet: snippetOf(blockText(m.blockId)), blockId: m.blockId },
            });
        }
        await deliverNotifications(deps, ws, items);
    };
}
/**
 * CMT-03 · NOTI-02 댓글 알림: 스레드 참여자 → comment_reply, 팔로워 → comment_on_followed, 본문 멘션 → mention.
 * 한 사람에게는 가장 구체적인 하나만 (mention > reply > followed)
 */
export function commentHandler(deps) {
    return async (job) => {
        const ws = job.workspaceId;
        const p = job.payload;
        const { rows } = await deps.db.execute(sql `
      SELECT id, thread_id, page_id, author_id, body_text, deleted_at FROM comments WHERE id = ${p.commentId} AND workspace_id = ${ws}`);
        const c = rows[0];
        if (!c || c.deleted_at)
            return;
        const participants = (await deps.db.execute(sql `
        SELECT DISTINCT author_id AS uid FROM comments
         WHERE thread_id = ${c.thread_id} AND id <> ${c.id} AND author_id IS NOT NULL
           AND created_at <= (SELECT created_at FROM comments WHERE id = ${c.id})
        UNION SELECT created_by FROM comment_threads WHERE id = ${c.thread_id} AND created_by IS NOT NULL`)).rows.map((r) => r.uid);
        const followers = (await deps.db.execute(sql `SELECT user_id FROM page_followers WHERE page_id = ${c.page_id} AND NOT muted`)).rows.map((r) => r.user_id);
        const snippet = snippetOf(c.body_text);
        const base = { pageId: c.page_id, actorId: p.actorId, threadId: c.thread_id, commentId: c.id };
        const chosen = new Map();
        // M2 보안 M-1: 댓글 멘션도 (페이지, 사람, 행위자) 세션당 한 번 + 행위자별 상한. 걸리면 답글·팔로우 알림으로 내려간다
        const mentions = [];
        for (const u of [...new Set(p.mentions ?? [])])
            if (u !== p.actorId && (await firstMentionInSession(deps.redis, c.page_id, u, p.actorId)))
                mentions.push(u);
        const allowed = mentions.slice(0, await takeMentionBudget(deps.redis, p.actorId, mentions.length));
        if (p.event === 'comment') {
            for (const u of allowed)
                chosen.set(u, { ...base, type: 'mention', userId: u, data: { snippet } });
            for (const u of participants)
                if (!chosen.has(u))
                    chosen.set(u, { ...base, type: 'comment_reply', userId: u, data: { snippet } });
        }
        for (const u of followers)
            if (!chosen.has(u))
                chosen.set(u, {
                    ...base,
                    type: 'comment_on_followed',
                    userId: u,
                    data: { snippet: p.event === 'comment' ? snippet : undefined, event: p.event },
                });
        const items = [...chosen.values()].map((i) => ({
            ...i,
            data: Object.fromEntries(Object.entries(i.data).filter(([, v]) => v !== undefined)),
        }));
        // 멘션된 사람은 자동 팔로우 (볼 수 있을 때)
        for (const u of p.mentions ?? [])
            if (await deps.perms.pageRole({ userId: u, workspaceId: ws }, c.page_id))
                await autoFollow(deps.db, ws, c.page_id, [u], 'mentioned');
        await deliverNotifications(deps, ws, items);
    };
}
/** 서비스가 받는 사람을 정한 알림 (shared, access_request, access_decided, review_*) */
export function directHandler(deps) {
    return async (job) => {
        const p = job.payload;
        await deliverNotifications(deps, job.workspaceId, p.items, {
            allowWithoutAccess: !!p.allowWithoutAccess,
        });
    };
}
//# sourceMappingURL=notify.js.map