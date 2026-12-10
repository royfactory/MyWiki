import type { DbOrTx } from '@libro/db';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { uuidArray } from '../../common/permission/permission.service.js';
import type { PageRow } from '../pages/page.repo.js';
import { refreshDbText } from './db.repo.js';

/** 보기 설정 안 속성 ID 바꾸기 (JSON 문자열 치환 — UUID라 다른 값과 겹치지 않는다) */
const remap = (json: unknown, map: Map<string, string>) => {
  let s = JSON.stringify(json ?? {});
  for (const [from, to] of map) s = s.split(from).join(to);
  return s;
};

/**
 * PAGE-05 + M4 복제: 복사된 DB마다 속성(새 ID)·값·보기(설정 안 속성 ID 바꿈)·보기 순서·행 템플릿을 복사한다.
 * pageMap: 원본 페이지 ID → 사본 ID (행 포함). 복사되지 않은 행의 값은 건너뛴다
 */
export async function copyDatabaseStructure(
  tx: DbOrTx,
  ws: string,
  pageMap: Map<string, string>,
  sources: PageRow[],
  /** 원본 보기 ID → 사본 보기 ID (미리 정해 두면 본문의 databaseView.viewId를 같이 바꿀 수 있다) */
  viewMap: Map<string, string> = new Map(),
) {
  for (const src of sources.filter((s) => s.kind === 'database')) {
    const dst = pageMap.get(src.id)!;
    const { rows: props } = await tx.execute<{
      id: string;
      name: string;
      type: string;
      config: unknown;
      sort_key: string;
      deleted_at: unknown;
    }>(sql`
      SELECT id, name, type, config, sort_key, deleted_at FROM db_properties WHERE workspace_id = ${ws} AND database_id = ${src.id} AND deleted_at IS NULL`);
    const propMap = new Map<string, string>();
    for (const p of props) {
      const id = uuidv7();
      propMap.set(p.id, id);
      await tx.execute(sql`
        INSERT INTO db_properties (id, database_id, workspace_id, name, type, config, sort_key)
        VALUES (${id}, ${dst}, ${ws}, ${p.name}, ${p.type}, ${JSON.stringify(p.config ?? {})}::jsonb, ${p.sort_key})`);
    }
    const rowPairs = sources
      .filter((s) => s.kind === 'row' && s.database_id === src.id)
      .map((s) => [s.id, pageMap.get(s.id)!] as const);
    if (rowPairs.length && propMap.size)
      await tx.execute(sql`
        INSERT INTO db_values (row_id, property_id, database_id, workspace_id, value, v_text, v_num, v_date, v_date_end, v_bool, v_ids, updated_by)
        SELECT m.dst_row, pm.dst_prop, ${dst}::uuid, v.workspace_id, v.value, v.v_text, v.v_num, v.v_date, v.v_date_end, v.v_bool, v.v_ids, v.updated_by
          FROM db_values v
          JOIN unnest(${uuidArray(rowPairs.map((r) => r[0]))}, ${uuidArray(rowPairs.map((r) => r[1]))}) AS m(src_row, dst_row) ON m.src_row = v.row_id
          JOIN unnest(${uuidArray([...propMap.keys()])}, ${uuidArray([...propMap.values()])}) AS pm(src_prop, dst_prop) ON pm.src_prop = v.property_id
         WHERE v.workspace_id = ${ws}`);
    const allMap = new Map([...propMap, ...rowPairs]);
    const { rows: views } = await tx.execute<{
      id: string;
      name: string;
      type: string;
      config: unknown;
      sort_key: string;
    }>(sql`
      SELECT id, name, type, config, sort_key FROM db_views WHERE workspace_id = ${ws} AND database_id = ${src.id}`);
    for (const v of views) {
      const id = viewMap.get(v.id) ?? uuidv7();
      await tx.execute(sql`
        INSERT INTO db_views (id, database_id, workspace_id, name, type, config, sort_key)
        VALUES (${id}, ${dst}, ${ws}, ${v.name}, ${v.type}, ${remap(v.config, allMap)}::jsonb, ${v.sort_key})`);
      if (rowPairs.length)
        await tx.execute(sql`
          INSERT INTO db_view_row_orders (view_id, row_id, group_key, sort_key)
          SELECT ${id}::uuid, m.dst_row, o.group_key, o.sort_key FROM db_view_row_orders o
            JOIN unnest(${uuidArray(rowPairs.map((r) => r[0]))}, ${uuidArray(rowPairs.map((r) => r[1]))}) AS m(src_row, dst_row) ON m.src_row = o.row_id
           WHERE o.view_id = ${v.id}`);
    }
    await tx.execute(sql`
      INSERT INTO db_row_templates (id, database_id, workspace_id, name, content_json, ydoc_state, default_values, is_default, sort_key)
      SELECT gen_random_uuid(), ${dst}::uuid, workspace_id, name, content_json, ydoc_state, ${sql`default_values`}, is_default, sort_key
        FROM db_row_templates WHERE workspace_id = ${ws} AND database_id = ${src.id}`);
    // 행 템플릿 기본값의 속성 ID
    const { rows: tpls } = await tx.execute<{ id: string; default_values: unknown }>(
      sql`SELECT id, default_values FROM db_row_templates WHERE workspace_id = ${ws} AND database_id = ${dst}`,
    );
    for (const t of tpls)
      await tx.execute(
        sql`UPDATE db_row_templates SET default_values = ${remap(t.default_values, propMap)}::jsonb WHERE workspace_id = ${ws} AND id = ${t.id}`,
      );
    await refreshDbText(
      tx,
      ws,
      rowPairs.map((r) => r[1]),
    );
  }
}
