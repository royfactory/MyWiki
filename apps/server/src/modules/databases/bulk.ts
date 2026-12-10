import type { DbOrTx } from '@libro/db';
import { treeFieldsFor } from '@libro/db';
import { LIMITS, type CellValue } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { generateKeyBetween } from 'fractional-indexing';
import { uuidv7 } from 'uuidv7';
import type { DocumentProcessor } from '../../collab/document-processor.js';
import { buildDocument } from '../pages/page.writer.js';
import type { PageRow } from '../pages/page.repo.js';
import { refreshDbText } from './db.repo.js';
import { encodeValue, type PropertyRow } from './values.js';

// DB-08 CSV 가져오기 등 많은 행을 한 번에 (행마다 page + 제목만 있는 문서 + search_docs + 값). 500행씩 묶어 넣는다

const BATCH = 500;

export async function bulkInsertRows(
  tx: DbOrTx,
  ws: string,
  dbPage: PageRow,
  processor: DocumentProcessor,
  rows: Array<{ title: string; values: Array<[PropertyRow, CellValue]> }>,
  createdBy: string,
  /** 배치마다 (넣은 행 수, 전체) — 큰 CSV 가져오기 진행률(job.progress) */
  onBatch?: (done: number, total: number) => Promise<void>,
): Promise<string[]> {
  const { rows: last } = await tx.execute<{ k: string | null }>(sql`
    SELECT max(sort_key COLLATE "C") AS k FROM pages WHERE workspace_id = ${ws} AND parent_id = ${dbPage.id}`);
  let key: string | null = last[0]?.k ?? null;
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const pageVals = [];
    const docVals = [];
    const searchVals = [];
    const valueVals = [];
    for (const r of chunk) {
      const id = uuidv7();
      ids.push(id);
      key = generateKeyBetween(key, null);
      const tree = treeFieldsFor(
        {
          id: dbPage.id,
          ancestorIds: dbPage.ancestor_ids,
          inheritPath: dbPage.inherit_path,
          boundaryPageId: dbPage.boundary_page_id,
        },
        id,
        true,
      );
      const doc = buildDocument(processor, null, r.title);
      const d = doc.processed;
      pageVals.push(sql`(${id}::uuid, ${ws}::uuid, ${dbPage.teamspace_id}::uuid, ${dbPage.owner_user_id}::uuid, ${dbPage.id}::uuid, ${key}, 'row',
        ${dbPage.id}::uuid, ${r.title}, ${tree.boundaryPageId}::uuid, ${`{${tree.inheritPath.join(',')}}`}::uuid[], ${`{${tree.ancestorIds.join(',')}}`}::uuid[],
        ${tree.depth}::smallint, ${createdBy}::uuid, ${createdBy}::uuid)`);
      docVals.push(sql`(${id}::uuid, ${ws}::uuid, ${Buffer.from(doc.state)}, ${JSON.stringify(d.contentJson)}::jsonb, ${d.textContent}, 1,
        ${doc.state.byteLength}, ${d.contentHash}, ${processor.schemaVersion}, ${createdBy}::uuid)`);
      searchVals.push(sql`(${id}::uuid, ${ws}::uuid, ${dbPage.teamspace_id}::uuid, 'row', ${r.title}, '', ${createdBy}::uuid, ${`{${createdBy}}`}::uuid[],
        ${`{${tree.inheritPath.join(',')}}`}::uuid[], ${tree.boundaryPageId}::uuid, ${dbPage.owner_user_id}::uuid)`);
      for (const [p, v] of r.values) {
        const e = encodeValue(p, v);
        if (!e) continue;
        valueVals.push(sql`(${id}::uuid, ${p.id}::uuid, ${dbPage.id}::uuid, ${ws}::uuid, ${JSON.stringify(e.value)}::jsonb, ${e.v_text}, ${e.v_num}::numeric,
          ${e.v_date}::timestamptz, ${e.v_date_end}::timestamptz, ${e.v_bool}::boolean,
          ${e.v_ids ? `{${e.v_ids.map((x) => `"${x}"`).join(',')}}` : null}::text[], ${createdBy}::uuid)`);
      }
    }
    await tx.execute(sql`
      INSERT INTO pages (id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, kind, database_id, title,
                         boundary_page_id, inherit_path, ancestor_ids, depth, created_by, updated_by)
      VALUES ${sql.join(pageVals, sql`, `)}`);
    await tx.execute(sql`
      INSERT INTO page_documents (page_id, workspace_id, ydoc_state, content_json, text_content, doc_version, byte_size,
                                  content_hash, schema_version, updated_by)
      VALUES ${sql.join(docVals, sql`, `)}`);
    await tx.execute(sql`
      INSERT INTO search_docs (page_id, workspace_id, teamspace_id, kind, title, body_text, created_by, editor_ids,
                               inherit_path, boundary_page_id, owner_user_id)
      VALUES ${sql.join(searchVals, sql`, `)}`);
    for (let j = 0; j < valueVals.length; j += 1000)
      await tx.execute(sql`
        INSERT INTO db_values (row_id, property_id, database_id, workspace_id, value, v_text, v_num, v_date, v_date_end, v_bool, v_ids, updated_by)
        VALUES ${sql.join(valueVals.slice(j, j + 1000), sql`, `)}`);
    await refreshDbText(tx, ws, ids.slice(i, i + BATCH));
    await onBatch?.(Math.min(i + BATCH, rows.length), rows.length);
  }
  void LIMITS;
  return ids;
}
