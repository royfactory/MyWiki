import { treeFieldsFor } from '@libro/db';
import { decodeYDoc, encodeYDoc, jsonToYDoc, setTitle } from '@libro/editor';
import { LIMITS } from '@libro/shared';
import { DomainError } from '../../common/errors/domain-error.js';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { replaceDerived } from '../../collab/persistence.js';
import { textArray } from '../../common/permission/permission.service.js';
import { getPage } from './page.repo.js';
export function buildDocument(processor, json, title) {
    const doc = jsonToYDoc(json ?? undefined, title);
    return finish(processor, doc);
}
function finish(processor, doc) {
    const processed = processor.process(doc);
    const state = encodeYDoc(doc);
    doc.destroy();
    return { state, processed };
}
/** 기존 상태를 복사하고 제목만 바꾼다 (복제) */
export function copyDocument(processor, state, title) {
    const doc = decodeYDoc(state);
    setTitle(doc, title);
    return finish(processor, doc);
}
export async function insertPage(tx, ws, p, doc, schemaVersion) {
    const id = p.id ?? uuidv7();
    // M3·M4 보안 중간 3: 클라이언트가 정한 ID는 한 번도 쓰인 적 없어야 한다 (페이지·DB 행 공통, DB 트리거 0008도 막는다)
    if (p.id) {
        const { rows } = await tx.execute(sql `
      SELECT 1 FROM pages WHERE id = ${p.id} UNION ALL SELECT 1 FROM page_tombstones WHERE id = ${p.id} LIMIT 1`);
        if (rows.length)
            throw new DomainError('CONFLICT', '쓸 수 없는 페이지 ID입니다');
    }
    const tree = treeFieldsFor(p.parent, id, p.inherit ?? true);
    await tx.execute(sql `
    INSERT INTO pages (id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, kind, database_id, title, icon,
                       inherit, boundary_page_id, inherit_path, ancestor_ids, depth, template_source_id, created_by, updated_by)
    VALUES (${id}, ${ws}, ${p.placement.teamspaceId}, ${p.placement.ownerUserId}, ${p.placement.parentId}, ${p.sortKey},
            ${p.kind}, ${p.databaseId ?? null}, ${p.title}, ${p.icon ? JSON.stringify(p.icon) : null}::jsonb,
            ${p.inherit ?? true}, ${tree.boundaryPageId}, ${`{${tree.inheritPath.join(',')}}`}::uuid[],
            ${`{${tree.ancestorIds.join(',')}}`}::uuid[], ${tree.depth}, ${p.templateSourceId ?? null}, ${p.createdBy}, ${p.createdBy})`);
    const d = doc.processed;
    await tx.execute(sql `
    INSERT INTO page_documents (page_id, workspace_id, ydoc_state, content_json, text_content, doc_version, byte_size,
                                content_hash, schema_version, updated_by)
    VALUES (${id}, ${ws}, ${Buffer.from(doc.state)}, ${JSON.stringify(d.contentJson)}::jsonb, ${d.textContent}, 1,
            ${doc.state.byteLength}, ${d.contentHash}, ${schemaVersion}, ${p.createdBy})`);
    await tx.execute(sql `
    INSERT INTO search_docs (page_id, workspace_id, teamspace_id, kind, title, body_text, block_offsets, block_ids,
                             created_by, editor_ids, inherit_path, boundary_page_id, owner_user_id)
    VALUES (${id}, ${ws}, ${p.placement.teamspaceId}, ${p.kind}, ${p.title}, ${d.bodyText.slice(0, LIMITS.searchBodyMaxChars)},
            ${`{${d.blockOffsets.join(',')}}`}::int[], ${textArray(d.blockIds)}, ${p.createdBy},
            ${`{${p.createdBy}}`}::uuid[], ${`{${tree.inheritPath.join(',')}}`}::uuid[], ${tree.boundaryPageId}, ${p.placement.ownerUserId})`);
    await tx.execute(sql `
    INSERT INTO page_followers (page_id, user_id, workspace_id, reason) VALUES (${id}, ${p.createdBy}, ${ws}, 'created')
    ON CONFLICT DO NOTHING`);
    await replaceDerived(tx, ws, id, d, p.createdBy);
    return (await getPage(tx, ws, id));
}
//# sourceMappingURL=page.writer.js.map