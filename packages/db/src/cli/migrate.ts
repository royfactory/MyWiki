import { createPool } from '../client.js';
import { runMigrations } from '../migrate.js';

const url = process.env.LIBRO_DATABASE_URL;
if (!url) {
  console.error('LIBRO_DATABASE_URL이 없습니다 (.env.example 참고)');
  process.exit(1);
}
const pool = createPool(url, 1);
try {
  const applied = await runMigrations(pool, { log: (m) => console.log(`  ${m}`) });
  console.log(applied.length ? `migrations applied: ${applied.length}` : 'migrations up to date');
} finally {
  await pool.end();
}
