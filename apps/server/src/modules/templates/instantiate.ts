import { newBlockId, type JSONContent } from '@libro/editor';
import type { DbOrTx } from '@libro/db';
import { sql } from 'drizzle-orm';

// TPL-02 적용 시점 변수 치환. {{오늘}}/{{today}} = 사용자 시간대의 YYYY-MM-DD, {{나}}/{{me}} = 사용자 이름.
// 블록 ID는 새로 만든다(원본·다른 적용본과 겹치지 않게). 페이지 링크·멘션은 그대로 둔다

export interface TemplateVars {
  today: string;
  me: string;
}

export function todayIn(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  }
}

export function replaceVars(text: string, v: TemplateVars): string {
  return text.replace(/\{\{(오늘|today|나|me)\}\}/g, (_m, k: string) =>
    k === '오늘' || k === 'today' ? v.today : v.me,
  );
}

export function instantiate(json: JSONContent, v: TemplateVars): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    const out: JSONContent = { ...n };
    if (typeof n.text === 'string') out.text = replaceVars(n.text, v);
    if (n.attrs && 'blockId' in n.attrs) out.attrs = { ...n.attrs, blockId: newBlockId() };
    if (n.content) out.content = n.content.map(walk);
    return out;
  };
  return walk(json);
}

/** 저장할 때: 블록 ID를 비운다 (적용 때 새로 만든다) */
export function stripForTemplate(json: JSONContent): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    const out: JSONContent = { ...n };
    if (n.attrs && 'blockId' in n.attrs) out.attrs = { ...n.attrs, blockId: null };
    if (n.content) out.content = n.content.map(walk);
    return out;
  };
  return walk(json);
}

/** 적용하는 사람의 변수 값 */
export async function templateVars(db: DbOrTx, actor: { userId: string }): Promise<TemplateVars> {
  const { rows } = await db.execute<{ name: string; timezone: string }>(
    sql`SELECT name, timezone FROM users WHERE id = ${actor.userId}`,
  );
  return { today: todayIn(rows[0]?.timezone ?? 'Asia/Seoul'), me: rows[0]?.name ?? '' };
}
