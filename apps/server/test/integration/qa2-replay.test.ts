import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectRt, login, pageId, startHarness, type Harness, type Session } from './harness.js';

// QA2 B12 (RT-03): 재전송 이벤트 1,000건이 모두 다른 페이지여도 1초 안에 (페이지 ID 묶음으로 한 번에 판정)

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자
let kang: Session; // 영업 (생산관리 공개 비멤버 view, IT 보안 비공개 못 봄)

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  park = await login(h, 'park.minsu');
  kang = await login(h, 'kang.dongwook');
}, 240_000);
afterAll(async () => h?.close());

/** 부모 아래에 하위 페이지 n개를 SQL로 만든다 (트리 열은 부모 기준) */
async function makeChildren(parentTitle: string, n: number, tag: string): Promise<string[]> {
  const parent = await pageId(h, parentTitle);
  const { rows } = await h.conn.pool.query<{ id: string }>(
    `INSERT INTO pages (id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, kind, title,
                        boundary_page_id, inherit_path, ancestor_ids, depth, created_by, updated_by)
     WITH x AS (SELECT g, gen_random_uuid() AS id FROM generate_series(1, $2::int) g)
     SELECT x.id, p.workspace_id, p.teamspace_id, p.owner_user_id, p.id, 'z' || lpad(x.g::text, 5, '0'), 'page',
            $3 || x.g, p.boundary_page_id, p.inherit_path || x.id, p.ancestor_ids || p.id, p.depth + 1, p.created_by, p.created_by
       FROM pages p, x
      WHERE p.id = $1
     RETURNING id`,
    [parent, n, tag],
  );
  return rows.map((r) => r.id);
}

async function appendEvents(pageIds: string[]) {
  const { rows } = await h.conn.pool.query(
    `SELECT seq FROM workspace_event_counters WHERE workspace_id = $1`,
    [ws],
  );
  const start = Number(rows[0].seq);
  await h.conn.pool.query(
    `INSERT INTO events (workspace_id, seq, type, page_ids, user_ids, data)
     SELECT $1, $2::bigint + g, 'page.updated', ARRAY[($3::uuid[])[g]], '{}',
            jsonb_build_object('pageId', ($3::uuid[])[g], 'changes', jsonb_build_object('title', 'x'))
       FROM generate_series(1, cardinality($3::uuid[])) g`,
    [ws, start, pageIds],
  );
  await h.conn.pool.query(`UPDATE workspace_event_counters SET seq = $2 WHERE workspace_id = $1`, [
    ws,
    start + pageIds.length,
  ]);
  return start;
}

describe('QA2 B12 재전송 배치 판정', () => {
  it('RT-03 서로 다른 페이지 1,000건 재전송이 1초 안에 끝나고, 볼 수 없는 페이지 이벤트는 거른다', async () => {
    // 500건은 공개 팀스페이스(생산관리, kang은 view) · 500건은 비공개(IT 보안, kang은 못 봄)
    const open = await makeChildren('품질 관리 매뉴얼', 500, 'qa2-open-');
    const closed = await makeChildren('보안 정책', 500, 'qa2-closed-');
    const mixed = open.flatMap((id, i) => [id, closed[i]!]);
    const start = await appendEvents(mixed);

    const runs: number[] = [];
    for (let i = 0; i < 3; i++) {
      // 같은 사용자의 권한 캐시(Redis perm:role)가 없는 상태에서 재기 (첫 회와 같은 조건)
      const keys = await h.conn.redis.keys('perm:role:*');
      if (keys.length) await h.conn.redis.del(...keys);
      const t0 = Date.now();
      const rt = await connectRt(h, kang, { cursor: String(start) });
      await rt.waitFor((f) => f.t === 'ready', 30_000);
      const ms = Date.now() - t0;
      const got = rt.events().map((f: { data: { pageId: string } }) => f.data.pageId);
      rt.close();
      runs.push(ms);
      expect(got).toHaveLength(500);
      expect(new Set(got)).toEqual(new Set(open));
    }
    console.log(`QA2-B12 replay 1000 distinct pages: ${runs.join(', ')}ms`);
    expect(Math.min(...runs)).toBeLessThan(1_000);
    expect(Math.max(...runs)).toBeLessThan(1_500);

    // 소유자는 둘 다 볼 수 있다 (생산관리 소유자, IT 보안은 못 봄 → 500건)
    const rt = await connectRt(h, park, { cursor: String(start) });
    await rt.waitFor((f) => f.t === 'ready', 30_000);
    expect(rt.events()).toHaveLength(500);
    rt.close();
  }, 90_000);

  it('RT-03 묶음 판정(pageRoles)은 건별 판정(pageRole)과 결과가 같다 (DB 행·휴지통·비공개·없는 ID 포함)', async () => {
    const { rows } = await h.conn.pool.query<{ id: string }>(
      `(SELECT id FROM pages WHERE workspace_id = $1 ORDER BY random() LIMIT 150)
       UNION (SELECT id FROM pages WHERE workspace_id = $1 AND kind = 'row' LIMIT 20)
       UNION (SELECT id FROM pages WHERE workspace_id = $1 AND deleted_at IS NOT NULL LIMIT 5)`,
      [ws],
    );
    const ids = [...rows.map((r) => r.id), '00000000-0000-4000-8000-000000000000', 'not-a-uuid'];
    for (const handle of ['kang.dongwook', 'park.minsu', 'lim.junho', 'admin']) {
      const s = await login(h, handle);
      const subj = { userId: s.userId, workspaceId: ws };
      const keys = await h.conn.redis.keys('perm:role:*');
      if (keys.length) await h.conn.redis.del(...keys);
      const batch = await h.perms.pageRoles(subj, ids);
      await h.perms.changed(ws, { userIds: [] }); // 에포크를 올려 건별 판정이 캐시를 쓰지 않게
      for (const id of ids)
        expect([handle, id, batch.get(id)]).toEqual([handle, id, await h.perms.pageRole(subj, id)]);
    }
  });
});
