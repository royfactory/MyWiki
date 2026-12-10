import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type pg from 'pg';
import type { StartedTestContainer } from 'testcontainers';
import { createDb, createPool, runMigrations, seed } from './index.js';
import { startPostgres } from './testing/postgres-container.js';

let container: StartedTestContainer;
let pool: pg.Pool;

beforeAll(async () => {
  const pgc = await startPostgres();
  container = pgc.container;
  pool = createPool(pgc.url, 4);
  await runMigrations(pool);
});
afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

const q = async <T = any>(text: string, values: unknown[] = []) =>
  (await pool.query(text, values)).rows as T[];

describe('WS-01 마이그레이션', () => {
  it('WS-01 두 번 돌려도 다시 적용하지 않는다', async () => {
    expect(await runMigrations(pool)).toEqual([]);
  });
  it('PERM-01 role_rank 함수와 pg_bigm·citext 확장이 있다', async () => {
    const [r] = await q(`SELECT role_rank('view') v, role_rank('full') f, role_rank('x') x`);
    expect(r).toEqual({ v: 1, f: 4, x: 0 });
    const ext = (await q(`SELECT extname FROM pg_extension`)).map((e) => e.extname);
    expect(ext).toEqual(expect.arrayContaining(['citext', 'pg_bigm']));
  });
  it('SRCH-02 search_docs에 gin_bigm_ops, pages에 inherit_path·ancestor_ids GIN', async () => {
    const idx = await q(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'`);
    const def = (n: string) => idx.find((i) => i.indexname === n)?.indexdef ?? '';
    // 0009: lower() 식 색인 (한글·영문 모두 색인, db_text 포함)
    expect(def('search_docs_title_lower_bigm')).toContain('gin_bigm_ops');
    expect(def('search_docs_body_lower_bigm')).toContain('gin_bigm_ops');
    expect(def('search_docs_db_lower_bigm')).toContain('lower(db_text)');
    expect(def('pages_title_lower_bigm')).toContain('gin_bigm_ops');
    expect(def('pages_inherit_path_gin')).toContain('gin (inherit_path)');
    expect(def('pages_ancestor_ids_gin')).toContain('gin (ancestor_ids)');
    expect(def('pages_tree_idx')).toContain('WHERE');
  });
  it('05 §3 모든 테이블이 있다', async () => {
    const t = (await q(`SELECT tablename FROM pg_tables WHERE schemaname='public'`)).map(
      (r) => r.tablename,
    );
    for (const name of [
      'users',
      'auth_identities',
      'sessions',
      'workspaces',
      'workspace_members',
      'teamspaces',
      'teamspace_members',
      'groups',
      'group_members',
      'pages',
      'page_documents',
      'page_versions',
      'version_attachments',
      'page_links',
      'page_mentions',
      'page_attachments',
      'page_headings',
      'search_docs',
      'page_grants',
      'access_requests',
      'comment_threads',
      'comments',
      'page_followers',
      'db_properties',
      'db_values',
      'db_views',
      'db_view_row_orders',
      'db_row_templates',
      'favorites',
      'page_visits',
      'user_tree_state',
      'notifications',
      'email_digests',
      'templates',
      'page_verifications',
      'files',
      'import_jobs',
      'export_jobs',
      'workspace_event_counters',
      'events',
      'jobs',
      'audit_logs',
    ])
      expect(t, name).toContain(name);
  });
});

describe('PAGE-01 영구 삭제 기록', () => {
  it('PAGE-01 pages 행을 지우면 page_tombstones에 ID가 남는다 (하위 CASCADE 포함)', async () => {
    const ws = (
      await q(
        `INSERT INTO workspaces (id, name, slug) VALUES (gen_random_uuid(), 't', 'tomb') RETURNING id`,
      )
    )[0].id;
    const u = (
      await q(
        `INSERT INTO users (id, email, name) VALUES (gen_random_uuid(), 'tomb@x.test', 't') RETURNING id`,
      )
    )[0].id;
    const a = (
      await q(
        `INSERT INTO pages (id, workspace_id, owner_user_id, sort_key, inherit_path) VALUES (gen_random_uuid(), $1, $2, 'a0', '{}') RETURNING id`,
        [ws, u],
      )
    )[0].id;
    const b = (
      await q(
        `INSERT INTO pages (id, workspace_id, owner_user_id, parent_id, sort_key, inherit_path) VALUES (gen_random_uuid(), $1, $2, $3, 'a0', '{}') RETURNING id`,
        [ws, u, a],
      )
    )[0].id;
    await q('DELETE FROM pages WHERE id = $1', [a]);
    const t = (await q('SELECT id FROM page_tombstones WHERE workspace_id = $1', [ws]))
      .map((r) => r.id)
      .sort();
    expect(t).toEqual([a, b].sort());
    await q('DELETE FROM workspaces WHERE id = $1', [ws]);
    await q('DELETE FROM users WHERE id = $1', [u]);
  });
});

describe('WS-01 시드 (05 §6)', () => {
  it('WS-01 워크스페이스 1개, 사용자 12명, 그룹 4, 팀스페이스 4(비공개 1), 두 번째 실행은 건너뛴다', async () => {
    const first = await seed(createDb(pool), { password: 'pw-1234' });
    expect(first.skipped).toBe(false);
    const again = await seed(createDb(pool), { password: 'pw-1234' });
    expect(again.skipped).toBe(true);
    const [c] = await q(`SELECT
      (SELECT count(*)::int FROM workspaces) ws, (SELECT count(*)::int FROM users) u,
      (SELECT count(*)::int FROM groups) g, (SELECT count(*)::int FROM teamspaces) t,
      (SELECT count(*)::int FROM teamspaces WHERE visibility='closed') closed,
      (SELECT count(*)::int FROM templates WHERE scope='builtin') tpl`);
    expect(c).toEqual({ ws: 1, u: 12, g: 4, t: 4, closed: 1, tpl: 10 });
    const roles = await q(
      `SELECT u.email, m.role FROM users u JOIN workspace_members m ON m.user_id=u.id WHERE m.role <> 'member'`,
    );
    expect(roles.sort((a, b) => a.email.localeCompare(b.email))).toEqual([
      { email: 'admin@sae-a.test', role: 'owner' },
      { email: 'manager@sae-a.test', role: 'admin' },
    ]);
    const [closed] = await q(`SELECT name FROM teamspaces WHERE visibility='closed'`);
    expect(closed.name).toBe('IT 보안');
  });

  it('PERM-02 모든 페이지의 ancestor_ids·inherit_path·boundary_page_id가 부모와 맞다', async () => {
    const rows = await q(
      `SELECT id, parent_id, inherit, ancestor_ids, inherit_path, boundary_page_id, depth FROM pages`,
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const p of rows) {
      const parent = p.parent_id ? byId.get(p.parent_id) : null;
      expect(p.ancestor_ids).toEqual(parent ? [...parent.ancestor_ids, parent.id] : []);
      expect(p.depth).toBe(p.ancestor_ids.length);
      if (!p.inherit) {
        expect(p.boundary_page_id).toBe(p.id);
        expect(p.inherit_path).toEqual([p.id]);
      } else {
        expect(p.boundary_page_id).toBe(parent ? parent.boundary_page_id : null);
        expect(p.inherit_path).toEqual(parent ? [...parent.inherit_path, p.id] : [p.id]);
      }
    }
    const broken = rows.filter((r) => !r.inherit);
    expect(broken).toHaveLength(1);
    // 상속 끊은 페이지 아래 자식은 그 페이지를 경계로 쓴다
    expect(rows.some((r) => r.boundary_page_id === broken[0].id && r.id !== broken[0].id)).toBe(
      true,
    );
  });

  it('PAGE-03 팀스페이스마다 페이지 3~6개 이상(중첩 포함), 모든 페이지에 본문·검색 행', async () => {
    const per = await q(`SELECT t.name, count(p.*)::int n, max(p.depth)::int d FROM teamspaces t
      JOIN pages p ON p.teamspace_id=t.id AND p.kind <> 'row' GROUP BY t.name`);
    for (const r of per) {
      expect(r.n).toBeGreaterThanOrEqual(3);
      expect(r.d).toBeGreaterThanOrEqual(1);
    }
    const [m] = await q(`SELECT
      (SELECT count(*)::int FROM pages p WHERE NOT EXISTS (SELECT 1 FROM page_documents d WHERE d.page_id=p.id)) nodoc,
      (SELECT count(*)::int FROM pages p WHERE NOT EXISTS (SELECT 1 FROM search_docs s WHERE s.page_id=p.id)) nosearch`);
    expect(m).toEqual({ nodoc: 0, nosearch: 0 });
  });

  it('COL-05 본문은 prosemirror XmlFragment를 가진 Y.Doc이고 content_json·text_content와 맞다', async () => {
    const [d] =
      await q(`SELECT d.ydoc_state, d.content_json, d.text_content, p.title FROM page_documents d
      JOIN pages p ON p.id=d.page_id WHERE p.title='근태 규정'`);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(d.ydoc_state));
    expect(doc.getText('title').toString()).toBe('근태 규정');
    const frag = doc.getXmlFragment('default');
    expect(frag.length).toBe(2);
    expect((frag.get(0) as Y.XmlElement).nodeName).toBe('heading');
    expect(frag.toString()).toContain('09:00~18:00');
    expect(d.content_json.content[1].type).toBe('paragraph');
    expect(d.text_content).toContain('유연 근무');
  });

  it('SRCH-02 한글 2글자 부분 일치 검색이 된다(pg_bigm)', async () => {
    const r = await q(`SELECT title FROM search_docs WHERE body_text LIKE likequery('불량')`);
    expect(r.map((x) => x.title)).toContain('불량 유형');
  });
});
