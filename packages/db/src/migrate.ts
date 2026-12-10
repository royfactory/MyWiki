import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));
const LOCK_ID = 7_310_250; // pg_advisory_lock 키 (동시에 여러 프로세스가 돌려도 하나씩)

/**
 * migrations/NNNN_*.sql을 이름 순서로 한 번씩 적용한다 (적용 기록: libro_migrations).
 * 파일 하나 = 트랜잭션 하나. 이미 적용한 파일의 내용이 바뀌었으면 거부한다(기존 마이그레이션 수정 금지).
 * 트랜잭션 밖에서 돌아야 하는 파일(CREATE INDEX CONCURRENTLY)은 이름에 `.notx.sql`을 붙인다.
 */
export async function runMigrations(
  pool: pg.Pool,
  opts: { folder?: string; log?: (m: string) => void } = {},
): Promise<string[]> {
  const folder = opts.folder ?? MIGRATIONS_FOLDER;
  const files = (await readdir(folder)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS libro_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM libro_migrations',
    );
    const done = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const file of files) {
      const sqlText = await readFile(`${folder}/${file}`, 'utf8');
      const checksum = createHash('sha256').update(sqlText).digest('hex');
      const prev = done.get(file);
      if (prev) {
        if (prev !== checksum)
          throw new Error(
            `이미 적용한 마이그레이션이 바뀌었습니다: ${file} (새 파일로 추가하세요)`,
          );
        continue;
      }
      const tx = !file.endsWith('.notx.sql');
      try {
        if (tx) await client.query('BEGIN');
        await client.query(sqlText);
        await client.query('INSERT INTO libro_migrations (name, checksum) VALUES ($1, $2)', [
          file,
          checksum,
        ]);
        if (tx) await client.query('COMMIT');
      } catch (err) {
        if (tx) await client.query('ROLLBACK').catch(() => {});
        throw new Error(`마이그레이션 실패: ${file}: ${(err as Error).message}`, { cause: err });
      }
      applied.push(file);
      opts.log?.(`applied ${file}`);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
  return applied;
}
