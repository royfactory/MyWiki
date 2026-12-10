import { parseArgs } from 'node:util';
import { createDb, createPool } from '../client.js';
import { SEED_EMAIL_DOMAIN } from '../seed/data.js';
import { resetData, seed } from '../seed/seed.js';

// 사용: pnpm db:seed [-- --reset]   (--reset은 로컬 데이터를 모두 지운다. 사람에게 먼저 묻는다)
const { values } = parseArgs({ options: { reset: { type: 'boolean', default: false } } });
const url = process.env.LIBRO_DATABASE_URL;
if (!url) {
  console.error('LIBRO_DATABASE_URL이 없습니다 (.env.example 참고)');
  process.exit(1);
}
if (
  process.env.NODE_ENV === 'production' ||
  !/@(localhost|127\.0\.0\.1|postgres)(:\d+)?\//.test(url)
) {
  console.error('시드는 로컬 개발 DB에서만 실행합니다.');
  process.exit(1);
}
const pool = createPool(url, 2);
const db = createDb(pool);
try {
  if (values.reset) {
    console.log('모든 데이터를 지웁니다 (--reset)');
    await resetData(db);
  }
  const started = Date.now();
  const r = await seed(db, {
    ...(process.env.LIBRO_SEED_PASSWORD ? { password: process.env.LIBRO_SEED_PASSWORD } : {}),
    log: (m) => console.log(`  ${m}`),
  });
  if (!r.skipped) {
    console.log(`seed done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    console.log(
      `로그인: admin@${SEED_EMAIL_DOMAIN}, manager@${SEED_EMAIL_DOMAIN} … / 비밀번호 LIBRO_SEED_PASSWORD`,
    );
  }
} finally {
  await pool.end();
}
