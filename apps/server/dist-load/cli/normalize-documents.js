import { pageDocuments } from '@libro/db';
import { decodeYDoc } from '@libro/editor';
import { sql } from 'drizzle-orm';
import { loadConfig } from '../config.js';
import { createConnections } from '../common/infra/connections.js';
import { createLogger } from '../common/infra/logger.js';
import { createEditorProcessor } from '../collab/document-processor.js';
import { migrateLegacyFragment } from '../collab/legacy.js';
import { DocumentStore } from '../collab/persistence.js';
import { Publisher } from '../realtime/publisher/publisher.js';
/**
 * 일회성 본문 정리 (M1): 기반 시드 문서를 @libro/editor 스키마로 맞춘다. 재시드하지 않는다.
 * - 본문 fragment `prosemirror` → `default` (정화 후)
 * - content_json·text_content·파생 테이블·search_docs를 editor 추출로 다시 만든다 (doc_version +1, 낙관적 잠금)
 * - 이미 맞는 문서는 건너뛴다 (여러 번 실행해도 안전)
 * 사용: pnpm --filter @libro/server docs:normalize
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
let migrated = 0;
let stored = 0;
let skipped = 0;
try {
    const { rows } = await conn.db.execute(sql `SELECT page_id, workspace_id FROM ${pageDocuments} ORDER BY page_id`);
    for (const r of rows) {
        const { state } = await store.load(r.workspace_id, r.page_id);
        if (!state)
            continue;
        const doc = decodeYDoc(state);
        if (migrateLegacyFragment(doc))
            migrated++;
        const res = await store.store(r.workspace_id, r.page_id, doc, null);
        if (res.skipped)
            skipped++;
        else
            stored++;
        doc.destroy();
    }
    console.log(`documents: ${rows.length}, legacy fragment migrated: ${migrated}, re-stored: ${stored}, unchanged: ${skipped}`);
}
finally {
    await conn.close();
}
//# sourceMappingURL=normalize-documents.js.map