import type { DbOrTx } from '@libro/db';
import { treeFieldsFor, type TreeParent } from '@libro/db';
import { decodeYDoc, encodeYDoc, jsonToYDoc, setTitle, type JSONContent } from '@libro/editor';
import {
  LIMITS,
  YDOC_FIELDS,
  type PageIcon,
  type PageKind,
  type PagePlacement,
} from '@libro/shared';
import { DomainError } from '../../common/errors/domain-error.js';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type * as Y from 'yjs';
import { XmlElement as YXmlElement } from 'yjs';
import type { DocumentProcessor, ProcessedDocument } from '../../collab/document-processor.js';
import { replaceDerived, type FileFilter } from '../../collab/persistence.js';
import { textArray } from '../../common/permission/permission.service.js';
import { getPage, type PageRow } from './page.repo.js';

// 새 페이지 쓰기 (05 §4.1). 새 페이지의 첫 본문은 생성 트랜잭션에서 만든다(아직 아무도 연결하지 않았다).
// 이미 있는 본문을 바꾸는 것은 collab 내부 명령만 (ADR-10)

export interface NewPage {
  id?: string;
  placement: PagePlacement;
  parent: TreeParent | null;
  sortKey: string;
  kind: PageKind;
  title: string;
  icon: PageIcon | null;
  createdBy: string;
  inherit?: boolean;
  templateSourceId?: string | null;
  databaseId?: string | null;
}

export function buildDocument(
  processor: DocumentProcessor,
  json: JSONContent | null,
  title: string,
) {
  const doc = jsonToYDoc(json ?? undefined, title);
  return finish(processor, doc);
}

function finish(processor: DocumentProcessor, doc: Y.Doc) {
  const processed = processor.process(doc);
  const state = encodeYDoc(doc);
  doc.destroy();
  return { state, processed };
}

/** 기존 상태를 복사하고 제목만 바꾼다 (복제) */
export function copyDocument(
  processor: DocumentProcessor,
  state: Uint8Array,
  title: string,
  /** M4: 인라인 DB 블록(databaseView)의 databaseId·viewId를 사본 ID로 (원본 ID → 사본 ID) */
  remap?: Map<string, string>,
) {
  const doc = decodeYDoc(state);
  setTitle(doc, title);
  if (remap?.size) remapDatabaseViews(doc, remap);
  return finish(processor, doc);
}

/** Y.Doc 본문의 databaseView 노드 참조(databaseId·viewId)를 바꾼다 (content_json은 finish가 다시 만든다) */
export function remapDatabaseViews(doc: Y.Doc, remap: Map<string, string>): number {
  let n = 0;
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const c of parent.toArray()) {
      if (!(c instanceof YXmlElement)) continue;
      if (c.nodeName === 'databaseView') {
        for (const attr of ['databaseId', 'viewId'] as const) {
          const v = c.getAttribute(attr);
          const to = typeof v === 'string' ? remap.get(v.toLowerCase()) : undefined;
          if (to) {
            c.setAttribute(attr, to);
            n++;
          }
        }
      } else walk(c);
    }
  };
  doc.transact(() => walk(doc.getXmlFragment(YDOC_FIELDS.content)));
  return n;
}

export async function insertPage(
  tx: DbOrTx,
  ws: string,
  p: NewPage,
  doc: { state: Uint8Array; processed: ProcessedDocument },
  schemaVersion: number,
  /**
   * 새 첨부로 연결할 fileId 거르기. 없으면 본문의 파일을 모두 연결한다 — 호출자가 본문을 먼저 걸러야 한다
   * (템플릿·행 템플릿 stripUnviewableFiles, 복제는 원본을 볼 수 있는 사람, 가져오기는 세션 업로드만)
   */
  fileFilter?: FileFilter,
): Promise<PageRow> {
  const id = p.id ?? uuidv7();
  // M3·M4 보안 중간 3: 클라이언트가 정한 ID는 한 번도 쓰인 적 없어야 한다 (페이지·DB 행 공통, DB 트리거 0008도 막는다)
  if (p.id) {
    // tenant-scope: 페이지 ID는 전역 고유 — 다른 워크스페이스에서 쓰인 ID도 거부해야 한다
    const { rows } = await tx.execute(sql`
      SELECT 1 FROM pages WHERE id = ${p.id} UNION ALL SELECT 1 FROM page_tombstones WHERE id = ${p.id} LIMIT 1`);
    if (rows.length) throw new DomainError('CONFLICT', '쓸 수 없는 페이지 ID입니다');
  }
  const tree = treeFieldsFor(p.parent, id, p.inherit ?? true);
  await tx.execute(sql`
    INSERT INTO pages (id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, kind, database_id, title, icon,
                       inherit, boundary_page_id, inherit_path, ancestor_ids, depth, template_source_id, created_by, updated_by)
    VALUES (${id}, ${ws}, ${p.placement.teamspaceId}, ${p.placement.ownerUserId}, ${p.placement.parentId}, ${p.sortKey},
            ${p.kind}, ${p.databaseId ?? null}, ${p.title}, ${p.icon ? JSON.stringify(p.icon) : null}::jsonb,
            ${p.inherit ?? true}, ${tree.boundaryPageId}, ${`{${tree.inheritPath.join(',')}}`}::uuid[],
            ${`{${tree.ancestorIds.join(',')}}`}::uuid[], ${tree.depth}, ${p.templateSourceId ?? null}, ${p.createdBy}, ${p.createdBy})`);
  const d = doc.processed;
  await tx.execute(sql`
    INSERT INTO page_documents (page_id, workspace_id, ydoc_state, content_json, text_content, doc_version, byte_size,
                                content_hash, schema_version, updated_by)
    VALUES (${id}, ${ws}, ${Buffer.from(doc.state)}, ${JSON.stringify(d.contentJson)}::jsonb, ${d.textContent}, 1,
            ${doc.state.byteLength}, ${d.contentHash}, ${schemaVersion}, ${p.createdBy})`);
  await tx.execute(sql`
    INSERT INTO search_docs (page_id, workspace_id, teamspace_id, kind, title, body_text, block_offsets, block_ids,
                             created_by, editor_ids, inherit_path, boundary_page_id, owner_user_id)
    VALUES (${id}, ${ws}, ${p.placement.teamspaceId}, ${p.kind}, ${p.title}, ${d.bodyText.slice(0, LIMITS.searchBodyMaxChars)},
            ${`{${d.blockOffsets.join(',')}}`}::int[], ${textArray(d.blockIds)}, ${p.createdBy},
            ${`{${p.createdBy}}`}::uuid[], ${`{${tree.inheritPath.join(',')}}`}::uuid[], ${tree.boundaryPageId}, ${p.placement.ownerUserId})`);
  await tx.execute(sql`
    INSERT INTO page_followers (page_id, user_id, workspace_id, reason) VALUES (${id}, ${p.createdBy}, ${ws}, 'created')
    ON CONFLICT DO NOTHING`);
  await replaceDerived(tx, ws, id, d, p.createdBy, fileFilter);
  return (await getPage(tx, ws, id))!;
}
