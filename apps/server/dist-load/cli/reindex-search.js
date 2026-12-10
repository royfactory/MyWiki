import { loadConfig } from '../config.js';
import { createConnections } from '../common/infra/connections.js';
import { createSearch } from '../common/infra/providers.js';
import { reindexSearch } from '../modules/search/reindex.js';
// SRCH-04 운영용: pnpm --filter @libro/server search:reindex (무중단, 한 페이지씩 UPSERT)
const config = loadConfig();
const conn = createConnections(config, { poolMax: 2 });
try {
    const n = await reindexSearch(conn.db, createSearch(config, conn.pool), {
        log: (m) => console.log(`  ${m}`),
    });
    console.log(`search reindexed: ${n} pages`);
}
finally {
    await conn.close();
}
//# sourceMappingURL=reindex-search.js.map