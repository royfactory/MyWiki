import type { Database } from '@libro/db';
import type { SearchProvider } from '@libro/providers';
import { splitText, LIMITS } from '@libro/shared';
import { sql } from 'drizzle-orm';

/**
 * SRCH-04 전체 색인 재구축: pages·page_documents·comments·db_values에서 search_docs를 다시 만든다.
 * 한 페이지씩 UPSERT라 재구축 중에도 검색이 동작한다(무중단). 처리한 수
 */
export async function reindexSearch(
  db: Database,
  search: SearchProvider,
  opts: { workspaceId?: string; batch?: number; log?: (m: string) => void } = {},
): Promise<number> {
  const batch = opts.batch ?? 500;
  let after = '00000000-0000-0000-0000-000000000000';
  let n = 0;
  for (;;) {
    const { rows } = await db.execute<{
      id: string;
      workspace_id: string;
      teamspace_id: string | null;
      kind: 'page' | 'database' | 'row';
      title: string;
      created_by: string | null;
      updated_by: string | null;
      updated_at: Date | string;
      inherit_path: string[];
      boundary_page_id: string | null;
      owner_user_id: string | null;
      deleted_at: unknown;
      text_content: string | null;
      editor_ids: string[] | null;
      verified: boolean;
      comment_text: string | null;
      db_text: string | null;
    }>(sql`
      SELECT p.id, p.workspace_id, p.teamspace_id, p.kind, p.title, p.created_by, p.updated_by, p.updated_at, p.inherit_path,
             p.boundary_page_id, p.owner_user_id, p.deleted_at, d.text_content, s.editor_ids,
             EXISTS (SELECT 1 FROM page_verifications v WHERE v.workspace_id = p.workspace_id AND v.page_id = p.id AND (v.expires_at IS NULL OR v.expires_at > now())) AS verified,
             (SELECT string_agg(c.body_text, E'\n' ORDER BY c.created_at) FROM comments c JOIN comment_threads t ON t.id = c.thread_id
               WHERE t.workspace_id = p.workspace_id AND t.page_id = p.id AND t.resolved_at IS NULL AND c.deleted_at IS NULL) AS comment_text,
             (SELECT string_agg(v.v_text, E'\n') FROM db_values v WHERE v.workspace_id = p.workspace_id AND v.row_id = p.id AND v.v_text IS NOT NULL) AS db_text
        FROM pages p LEFT JOIN page_documents d ON d.page_id = p.id AND d.workspace_id = p.workspace_id
        LEFT JOIN search_docs s ON s.page_id = p.id AND s.workspace_id = p.workspace_id
       WHERE p.id > ${after}::uuid ${opts.workspaceId ? sql`AND p.workspace_id = ${opts.workspaceId}` : sql``}
       ORDER BY p.id LIMIT ${batch}`);
    if (!rows.length) break;
    for (const r of rows) {
      const split = splitText(r.text_content ?? '');
      const max = LIMITS.searchBodyMaxChars;
      const keep = split.offsets.filter((o) => o < max).length;
      await search.index({
        pageId: r.id,
        workspaceId: r.workspace_id,
        teamspaceId: r.teamspace_id,
        kind: r.kind,
        title: r.title,
        bodyText: split.bodyText.slice(0, max),
        blockOffsets: split.offsets.slice(0, keep),
        blockIds: split.blockIds.slice(0, keep),
        commentText: (r.comment_text ?? '').slice(0, max),
        dbText: (r.db_text ?? '').slice(0, max),
        createdBy: r.created_by,
        editorIds: [...new Set([...(r.editor_ids ?? []), ...(r.updated_by ? [r.updated_by] : [])])],
        verified: r.verified,
        updatedAt: new Date(r.updated_at),
        inheritPath: r.inherit_path,
        boundaryPageId: r.boundary_page_id,
        ownerUserId: r.owner_user_id,
        deleted: !!r.deleted_at,
      });
      n++;
    }
    after = rows.at(-1)!.id;
    opts.log?.(`reindexed ${n}`);
  }
  return n;
}
