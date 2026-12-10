import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import * as schema from '@libro/db';
import { extractSql, hasWorkspaceScope, listFiles, scan, tenantRefs } from './sql-scan.js';

// WS-01 코드 규칙 (CLAUDE.md 규칙 2): 테넌트 테이블(workspace_id 열이 있는 테이블, 스키마에서 만든다)을
// FROM / JOIN / UPDATE / DELETE 하는 SQL 조각에는 workspace_id 조건이 있어야 한다.
// 예외는 조각 바로 위에 `// tenant-scope: <사유>` 주석으로만 둔다 (운영 전체 cron·jobs 큐·서명 검증 경로·전역 ID 검사 등).
// 범위: apps/server/src/**/*.ts (테스트 제외). src/cli/**는 모든 워크스페이스를 고치는 운영 도구라 뺀다.

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/** 05 테넌트 테이블 = drizzle 스키마에서 workspace_id(workspaceId) 열을 가진 테이블 */
function tenantTables(): Set<string> {
  const sym = (o: object, d: string) => {
    const k = Object.getOwnPropertySymbols(o).find((x) => x.description === d);
    return k ? (o as Record<symbol, unknown>)[k] : undefined;
  };
  const out = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!v || typeof v !== 'object') continue;
    const name = sym(v, 'drizzle:Name');
    const cols = sym(v, 'drizzle:Columns') as Record<string, { name: string }> | undefined;
    if (typeof name !== 'string' || !cols) continue;
    if (Object.values(cols).some((c) => c.name === 'workspace_id' || c.name === 'workspaceId'))
      out.add(name);
  }
  return out;
}

const MARKER = /tenant-scope:\s*(\S.{4,})/;

describe('WS-01 테넌트 쿼리 정적 검사', () => {
  const tenant = tenantTables();

  it('WS-01 테넌트 테이블 목록을 스키마에서 만든다 (workspace_id 열)', () => {
    for (const t of ['pages', 'page_documents', 'page_grants', 'comments', 'db_values', 'files'])
      expect(tenant.has(t)).toBe(true);
    for (const t of ['users', 'workspaces', 'sessions']) expect(tenant.has(t)).toBe(false);
  });

  it('WS-01 src의 모든 SQL 조각은 테넌트 테이블을 읽거나 바꿀 때 workspace_id 조건이 있다 (예외는 사유 주석)', () => {
    const files = listFiles(
      SRC,
      (p) => p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.includes('/cli/'),
    );
    expect(files.length).toBeGreaterThan(100);
    const bad = scan(SRC, files, tenant).filter((v) => !MARKER.test(v.comment));
    expect(
      bad.map(
        (v) =>
          `${v.file}:${v.line} [${v.tables.join(',')}] ${v.text.replace(/\s+/g, ' ').trim().slice(0, 120)}`,
      ),
    ).toEqual([]);
  });

  it('WS-01 검사기 자체: 조건 없음·열 이름만 있음은 위반, 조건·별칭 조건·사유 주석은 통과', () => {
    const t = new Set(['pages', 'comments']);
    const frags = (src: string) =>
      extractSql(src).filter((f) => tenantRefs(f.text, t).length && !hasWorkspaceScope(f.text));
    expect(frags('db.execute(sql`SELECT id FROM pages WHERE id = ${id}`)')).toHaveLength(1);
    expect(frags('sql`SELECT id, workspace_id FROM pages WHERE id = ${id}`')).toHaveLength(1);
    expect(frags('sql`UPDATE comments SET x = 1 WHERE id = ${id}`')).toHaveLength(1);
    expect(frags('sql`DELETE FROM comments WHERE id = ${id}`')).toHaveLength(1);
    expect(frags('sql`SELECT 1 FROM users u JOIN pages p ON p.id = u.id`')).toHaveLength(1);
    expect(
      frags('sql`SELECT id FROM pages WHERE workspace_id = ${ws} AND id = ${id}`'),
    ).toHaveLength(0);
    expect(
      frags('sql`SELECT 1 FROM pages p JOIN comments c ON c.workspace_id = p.workspace_id`'),
    ).toHaveLength(0);
    expect(frags('sql`SELECT 1 FROM users WHERE id = ${id}`')).toHaveLength(0);
    // 중첩 템플릿·문자열 안의 괄호
    expect(
      frags(
        'sql`SELECT ${`{${ids.join(",")}}`}::uuid[] FROM pages WHERE ${x ? sql`a` : sql`b`} AND id = 1`',
      ),
    ).toHaveLength(1);
    const withMarker = extractSql(
      '// tenant-scope: 운영 cron 전체 정리\nsql`DELETE FROM pages WHERE id = 1`',
    )[0]!;
    expect(MARKER.test(withMarker.comment)).toBe(true);
    // 주석은 다음 조각 하나에만
    const two = extractSql(
      '// tenant-scope: 운영 cron 전체 정리\nsql`DELETE FROM pages WHERE id = 1`;\nsql`DELETE FROM pages WHERE id = 2`',
    );
    expect(MARKER.test(two[1]!.comment)).toBe(false);
    // 사유 없는 표시는 인정하지 않는다
    expect(MARKER.test(extractSql('// tenant-scope:\nsql`DELETE FROM pages`')[0]!.comment)).toBe(
      false,
    );
  });
});
