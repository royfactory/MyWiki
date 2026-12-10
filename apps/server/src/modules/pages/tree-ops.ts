import type { DbOrTx } from '@libro/db';
import { treeFieldsFor, type TreeParent } from '@libro/db';
import { sql } from 'drizzle-orm';
import { subtree, type PageRow } from './page.repo.js';

/**
 * 페이지와 하위 전체의 ancestor_ids·inherit_path·boundary·depth·팀스페이스를 다시 계산해 쓴다 (05 §4.5).
 * 상속 끄기·켜기(PERM-03), 휴지통 복원(VER-04)이 쓴다. 이동(PAGE-04)도 같은 계산이다.
 * rootInherit를 주면 루트의 inherit도 바꾼다. includeDeleted: 휴지통에서 복원할 때
 */
export async function rewriteSubtree(
  tx: DbOrTx,
  ws: string,
  rootId: string,
  parent: TreeParent | null,
  placement: { teamspaceId: string | null; ownerUserId: string | null },
  opts: { rootInherit?: boolean; includeDeleted?: boolean } = {},
): Promise<PageRow[]> {
  const rows = await subtree(tx, ws, rootId, {
    forUpdate: true,
    // 휴지통 하위도 함께 (M3·M4 보안 중간 2: 이동·상속 변경 뒤 복원하면 옛 경로가 남던 문제)
    includeDeleted: opts.includeDeleted ?? true,
  });
  const fields = new Map<string, TreeParent>();
  const updates: Array<{
    id: string;
    anc: string[];
    path: string[];
    boundary: string | null;
    depth: number;
  }> = [];
  for (const r of rows) {
    const isRoot = r.id === rootId;
    const p = isRoot ? parent : (fields.get(r.parent_id!) ?? null);
    const inherit = isRoot && opts.rootInherit !== undefined ? opts.rootInherit : r.inherit;
    const f = treeFieldsFor(p, r.id, inherit);
    fields.set(r.id, { id: r.id, ...f });
    updates.push({
      id: r.id,
      anc: f.ancestorIds,
      path: f.inheritPath,
      boundary: f.boundaryPageId,
      depth: f.depth,
    });
  }
  const payload = JSON.stringify(updates);
  await tx.execute(sql`
    UPDATE pages p SET
      ancestor_ids = ARRAY(SELECT jsonb_array_elements_text(x.v->'anc'))::uuid[],
      inherit_path = ARRAY(SELECT jsonb_array_elements_text(x.v->'path'))::uuid[],
      boundary_page_id = (x.v->>'boundary')::uuid,
      depth = (x.v->>'depth')::smallint,
      teamspace_id = ${placement.teamspaceId}::uuid,
      owner_user_id = ${placement.ownerUserId}::uuid
      FROM jsonb_array_elements(${payload}::jsonb) x(v)
     WHERE p.workspace_id = ${ws} AND p.id = (x.v->>'id')::uuid`);
  if (opts.rootInherit !== undefined)
    await tx.execute(
      sql`UPDATE pages SET inherit = ${opts.rootInherit} WHERE workspace_id = ${ws} AND id = ${rootId}`,
    );
  await tx.execute(sql`
    UPDATE search_docs s SET
      inherit_path = ARRAY(SELECT jsonb_array_elements_text(x.v->'path'))::uuid[],
      boundary_page_id = (x.v->>'boundary')::uuid,
      teamspace_id = ${placement.teamspaceId}::uuid,
      owner_user_id = ${placement.ownerUserId}::uuid
      FROM jsonb_array_elements(${payload}::jsonb) x(v)
     WHERE s.workspace_id = ${ws} AND s.page_id = (x.v->>'id')::uuid`);
  return rows;
}
