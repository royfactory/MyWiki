// k6용 access token 목록 (load0001..N, 15분 유효): /tmp/libro-load/data/k6-tokens.json
//   node tests/load/prep/k6-tokens.mjs [N=1000]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, loadUsers } from '../lib/common.mjs';

const n = Number(process.argv[2] ?? 1000);
const t0 = Date.now();
const users = await loadUsers(n);
writeFileSync(join(DATA, 'k6-tokens.json'), JSON.stringify(users.map((u) => u.token)));
console.log(`${n} tokens in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
