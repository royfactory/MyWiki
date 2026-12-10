import { newBlockId } from '@libro/editor';
import { sql } from 'drizzle-orm';
export function todayIn(timezone, now = new Date()) {
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: timezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(now);
    }
    catch {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Seoul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(now);
    }
}
export function replaceVars(text, v) {
    return text.replace(/\{\{(오늘|today|나|me)\}\}/g, (_m, k) => k === '오늘' || k === 'today' ? v.today : v.me);
}
export function instantiate(json, v) {
    const walk = (n) => {
        const out = { ...n };
        if (typeof n.text === 'string')
            out.text = replaceVars(n.text, v);
        if (n.attrs && 'blockId' in n.attrs)
            out.attrs = { ...n.attrs, blockId: newBlockId() };
        if (n.content)
            out.content = n.content.map(walk);
        return out;
    };
    return walk(json);
}
/** 저장할 때: 블록 ID를 비운다 (적용 때 새로 만든다) */
export function stripForTemplate(json) {
    const walk = (n) => {
        const out = { ...n };
        if (n.attrs && 'blockId' in n.attrs)
            out.attrs = { ...n.attrs, blockId: null };
        if (n.content)
            out.content = n.content.map(walk);
        return out;
    };
    return walk(json);
}
/** 적용하는 사람의 변수 값 */
export async function templateVars(db, actor) {
    const { rows } = await db.execute(sql `SELECT name, timezone FROM users WHERE id = ${actor.userId}`);
    return { today: todayIn(rows[0]?.timezone ?? 'Asia/Seoul'), me: rows[0]?.name ?? '' };
}
//# sourceMappingURL=instantiate.js.map