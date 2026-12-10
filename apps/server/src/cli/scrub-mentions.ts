import { decodeYDoc } from '@libro/editor';
import { sanitizeCommentDoc, type CommentDoc } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { createConnections } from '../common/infra/connections.js';
import { createLogger } from '../common/infra/logger.js';
import { createEditorProcessor } from '../collab/document-processor.js';
import { scrubMentionLabels } from '../collab/mentions.js';
import { DocumentStore } from '../collab/persistence.js';
import { Publisher } from '../realtime/publisher/publisher.js';

/**
 * 일회성 정리 (M2 보안 M-2·L-5): 이미 저장된 문서·댓글의 페이지 멘션 label을 비우고 사람 멘션 label을 실제 이름으로.
 * 문서는 Y.Doc에 반영해 저장(doc_version +1, 낙관적 잠금 — 열린 collab 문서는 다음 저장 때 merge), 댓글은 본문·평문을 다시 만든다.
 * 이미 맞는 것은 건너뛴다 (여러 번 실행해도 안전). 사용: pnpm --filter @libro/server mentions:scrub
 */
const config = loadConfig();
const conn = createConnections(config, { poolMax: 2 });
const logger = createLogger('worker', config.LIBRO_LOG_LEVEL);
const store = new DocumentStore({
  db: conn.db,
  publisher: new Publisher(conn.db, conn),
  processor: createEditorProcessor({ origins: config.allowedOrigins }),
  logger,
});
const names = async (ws: string, ids: string[]) => {
  const { rows } = await conn.pool.query<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $1 WHERE u.id = ANY($2::uuid[])`,
    [ws, ids],
  );
  return new Map(rows.map((r) => [r.id, r.name]));
};
let docs = 0;
let docsChanged = 0;
let comments = 0;
let commentsChanged = 0;
try {
  const { rows } = await conn.db.execute<{ page_id: string; workspace_id: string }>(
    sql`SELECT page_id, workspace_id FROM page_documents WHERE content_json::text LIKE '%"mention"%' ORDER BY page_id`,
  );
  for (const r of rows) {
    docs++;
    const { state } = await store.load(r.workspace_id, r.page_id);
    if (!state) continue;
    const doc = decodeYDoc(state);
    const n = await scrubMentionLabels(doc, (ids) => names(r.workspace_id, ids));
    const res = await store.store(r.workspace_id, r.page_id, doc, null);
    if (n || !res.skipped) docsChanged++;
    doc.destroy();
  }
  const { rows: cs } = await conn.db.execute<{
    id: string;
    workspace_id: string;
    body: CommentDoc;
    body_text: string;
  }>(
    sql`SELECT id, workspace_id, body, body_text FROM comments WHERE deleted_at IS NULL AND body::text LIKE '%"mention"%'`,
  );
  for (const c of cs) {
    comments++;
    const userIds = c.body.content.flatMap((p) =>
      (p.content ?? []).flatMap((x) =>
        x.type === 'mention' && x.attrs.kind === 'user' ? [x.attrs.id.toLowerCase()] : [],
      ),
    );
    const nm = userIds.length ? await names(c.workspace_id, userIds) : new Map<string, string>();
    const relabeled: CommentDoc = {
      ...c.body,
      content: c.body.content.map((p) => ({
        ...p,
        ...(p.content
          ? {
              content: p.content.map((x) =>
                x.type === 'mention' && x.attrs.kind === 'user'
                  ? { ...x, attrs: { ...x.attrs, label: nm.get(x.attrs.id.toLowerCase()) ?? '' } }
                  : x,
              ),
            }
          : {}),
      })),
    };
    const s = sanitizeCommentDoc(relabeled);
    // jsonb 비교 (키 순서와 무관)
    const { rows: upd } = await conn.db.execute(sql`
      UPDATE comments SET body = ${JSON.stringify(s.doc)}::jsonb, body_text = ${s.text}
       WHERE workspace_id = ${c.workspace_id} AND id = ${c.id} AND (body IS DISTINCT FROM ${JSON.stringify(s.doc)}::jsonb OR body_text IS DISTINCT FROM ${s.text})
       RETURNING id`);
    if (upd.length) commentsChanged++;
  }
  // 댓글 평문이 바뀌었으면 검색 색인의 댓글 글자도 다시
  if (commentsChanged)
    await conn.db.execute(sql`
      UPDATE search_docs s SET comment_text = COALESCE((
        SELECT left(string_agg(c.body_text, E'\\n' ORDER BY c.created_at), 200000) FROM comments c JOIN comment_threads t ON t.id = c.thread_id
         WHERE t.page_id = s.page_id AND t.resolved_at IS NULL AND c.deleted_at IS NULL), '')
       WHERE s.page_id IN (SELECT DISTINCT page_id FROM comments WHERE body::text LIKE '%"mention"%')`);
  console.log(
    `documents with mentions: ${docs}, changed: ${docsChanged}; comments with mentions: ${comments}, changed: ${commentsChanged}`,
  );
} finally {
  await conn.close();
}
