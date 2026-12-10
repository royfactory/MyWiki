import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { clearRateLimits, login, startHarness, type Harness, type Session } from './harness.js';

// QA 3차 서버: DB-03 표 보기 위·아래 삽입, DB-04 같은 열 안 옮기기, NFR-01 API 응답 압축
// (DB-08 큰 CSV 완료 알림·202는 m4-database.test.ts의 큰 CSV 테스트에)

let h: Harness;
let choi: Session; // 생산관리 멤버 (edit)
let prodTs: string;

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  choi = await login(h, 'choi.jiwon');
  prodTs = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '생산관리'`)).rows[0]
    .id;
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

type Db = {
  id: string;
  properties: Array<{ id: string; name: string; type: string; config: any }>;
  views: Array<{ id: string; type: string }>;
};
const newDb = async (body: object) => {
  const r = await choi.api('POST', '/databases', { teamspaceId: prodTs, ...body });
  if (r.status !== 201) throw new Error(`db ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.database as Db;
};
const query = async (db: Db, body: object = {}) => {
  const r = await choi.api('POST', `/databases/${db.id}/query`, {
    viewId: db.views[0]!.id,
    ...body,
  });
  expect(r.status).toBe(200);
  return r.body.rows as Array<{ id: string; title: string }>;
};
const addRow = async (db: Db, body: object) => {
  const r = await choi.api('POST', `/databases/${db.id}/rows`, body);
  expect(r.status).toBe(201);
  return r.body.row as { id: string; title: string };
};

describe('QA3 DB-03 표 보기 위·아래 삽입', () => {
  it('DB-03 viewId를 보내도 표 보기(정렬·그룹 없음)는 기준 행 위·아래에 넣는다', async () => {
    const db = await newDb({ title: '삽입 DB' });
    const vid = db.views[0]!.id;
    const base = await query(db);
    expect(base.length).toBeGreaterThanOrEqual(2);
    const [r0, r1] = base;
    const below = await addRow(db, { title: '첫 행 아래', viewId: vid, afterRowId: r0!.id });
    const above = await addRow(db, { title: '둘째 행 위', viewId: vid, beforeRowId: r1!.id });
    const top = await addRow(db, { title: '맨 위', viewId: vid, beforeRowId: r0!.id });
    const now = await query(db);
    expect(now.map((r) => r.id).slice(0, 5)).toEqual([top.id, r0!.id, below.id, above.id, r1!.id]);
    // 위치 없이 + 새 행은 맨 끝
    const last = await addRow(db, { title: '끝', viewId: vid });
    expect((await query(db)).at(-1)!.id).toBe(last.id);
  });

  it('DB-03 정렬이 걸린 보기에서는 정렬이 이긴다 (위치는 같은 값끼리만)', async () => {
    const db = await newDb({ title: '정렬 DB' });
    const num = (
      await choi.api('POST', `/databases/${db.id}/properties`, { name: '번호', type: 'number' })
    ).body.property as { id: string };
    const vid = db.views[0]!.id;
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/views/${vid}`, {
          config: { sorts: [{ propertyId: num.id, dir: 'asc' }] },
        })
      ).status,
    ).toBe(200);
    const a = await addRow(db, { title: 'A1', values: { [num.id]: 1 } });
    const b = await addRow(db, { title: 'B3', values: { [num.id]: 3 } });
    // B3 위에 넣지만 값 5 → 정렬상 B3 뒤
    const c = await addRow(db, {
      title: 'C5',
      viewId: vid,
      beforeRowId: b.id,
      values: { [num.id]: 5 },
    });
    // 같은 값(1)이면 기준 행(A1) 위
    const d = await addRow(db, {
      title: 'D1',
      viewId: vid,
      beforeRowId: a.id,
      values: { [num.id]: 1 },
    });
    const ids = (await query(db)).map((r) => r.id);
    const pos = (id: string) => ids.indexOf(id);
    expect(pos(d.id)).toBe(pos(a.id) - 1);
    expect(pos(a.id)).toBeLessThan(pos(b.id));
    expect(pos(b.id)).toBeLessThan(pos(c.id));
  });
});

describe('QA3 DB-04 보드 같은 열 안 옮기기', () => {
  const setup = async () => {
    const db = await newDb({ title: '보드 순서', view: 'board' });
    const vid = db.views[0]!.id;
    // 새 DB의 기본 행 3개는 "값 없음" 열, 보기 순서 키가 없다
    const col = await query(db, { groupKey: null });
    expect(col).toHaveLength(3);
    const { rows: keyed } = await h.conn.pool.query(
      'SELECT count(*)::int AS n FROM db_view_row_orders WHERE view_id = $1',
      [vid],
    );
    expect(keyed[0].n).toBe(0);
    return { db, vid, c: col.map((r) => r.id) as [string, string, string] };
  };
  const move = async (db: Db, vid: string, body: object) => {
    const r = await choi.api('POST', `/databases/${db.id}/views/${vid}/move-row`, {
      groupKey: null,
      ...body,
    });
    expect(r.status).toBe(200);
  };

  it('DB-04 c1을 c3 앞으로(아래로 옮기기, beforeRowId) → c2, c1, c3', async () => {
    const { db, vid, c } = await setup();
    await move(db, vid, { rowId: c[0], beforeRowId: c[2] });
    expect((await query(db, { groupKey: null })).map((r) => r.id)).toEqual([c[1], c[0], c[2]]);
  });

  it('DB-04 c1을 c2 뒤로(afterRowId) → c2, c1, c3, 다시 c3을 맨 위로(위로 옮기기) → c3, c2, c1', async () => {
    const { db, vid, c } = await setup();
    await move(db, vid, { rowId: c[0], afterRowId: c[1] });
    expect((await query(db, { groupKey: null })).map((r) => r.id)).toEqual([c[1], c[0], c[2]]);
    await move(db, vid, { rowId: c[2], beforeRowId: c[1] });
    expect((await query(db, { groupKey: null })).map((r) => r.id)).toEqual([c[2], c[1], c[0]]);
  });

  it('DB-04 다른 열에서 옮겨 와도 그 열의 키 없는 카드 순서가 유지된다', async () => {
    const { db, vid, c } = await setup();
    const st = db.properties.find((p) => p.type === 'status')!;
    const todo = st.config.options[0].id as string;
    // c1을 할 일 열로 → 그 열에 c4(키 없음) 추가 후 c1을 c4 뒤로
    await move(db, vid, { rowId: c[0], groupKey: todo });
    const c4 = await addRow(db, { title: 'c4', values: { [st.id]: todo } });
    await move(db, vid, { rowId: c[0], groupKey: todo, afterRowId: c4.id });
    expect((await query(db, { groupKey: todo })).map((r) => r.id)).toEqual([c4.id, c[0]]);
    // 남은 값 없음 열은 그대로
    expect((await query(db, { groupKey: null })).map((r) => r.id)).toEqual([c[1], c[2]]);
  });
});

describe('QA3 NFR-01 페이지 응답 압축', () => {
  it('NFR-01 300블록 페이지 GET /pages/:id는 br·gzip으로 압축되고 내용은 같다 (인증 경로·작은 응답은 그대로)', async () => {
    const created = await choi.api('POST', '/pages', { teamspaceId: prodTs, title: '300블록' });
    expect(created.status).toBe(201);
    const pid = created.body.page.id as string;
    const content = Array.from({ length: 300 }, (_, i) => ({
      type: i % 10 === 0 ? 'heading' : 'paragraph',
      attrs: {
        blockId: `01JF${String(i).padStart(22, '0')}`,
        ...(i % 10 === 0 ? { level: 2 } : {}),
      },
      content: [
        {
          type: 'text',
          text: `${i}번째 블록: 생산 일정과 품질 점검 결과를 정리합니다. 베트남 공장 라인 ${i % 7}.`,
        },
      ],
    }));
    const port = (h.collab.internalServer.address() as AddressInfo).port;
    const cmd = await fetch(`http://127.0.0.1:${port}/internal/docs/${pid}/commands`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'replace_content',
        actorId: choi.userId,
        reason: 'template',
        payload: { contentJson: { type: 'doc', content } },
      }),
    });
    expect(cmd.status).toBe(200);

    const plain = await choi.api('GET', `/pages/${pid}`);
    expect(plain.status).toBe(200);
    expect(plain.body.contentJson.content).toHaveLength(300);
    const raw = (
      await h.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'GET',
          url: `/api/v1/pages/${pid}`,
          headers: { authorization: `Bearer ${choi.token}` },
        })
    ).rawPayload;
    const run = async (enc: string) => {
      const t0 = performance.now();
      const r = await h.app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'GET',
          url: `/api/v1/pages/${pid}`,
          headers: { authorization: `Bearer ${choi.token}`, 'accept-encoding': enc },
        });
      return { r, ms: performance.now() - t0 };
    };
    const g = await run('gzip, deflate');
    const b = await run('gzip, deflate, br');
    expect(g.r.headers['content-encoding']).toBe('gzip');
    expect(b.r.headers['content-encoding']).toBe('br');
    expect(String(g.r.headers.vary)).toMatch(/accept-encoding/i);
    expect(JSON.parse(gunzipSync(g.r.rawPayload).toString())).toEqual(plain.body);
    expect(JSON.parse(brotliDecompressSync(b.r.rawPayload).toString())).toEqual(plain.body);
    console.log(
      `QA3-NFR01 GET /pages/:id 300 blocks: raw ${raw.byteLength}B, gzip ${g.r.rawPayload.byteLength}B (${g.ms.toFixed(0)}ms), br ${b.r.rawPayload.byteLength}B (${b.ms.toFixed(0)}ms)`,
    );
    expect(b.r.rawPayload.byteLength).toBeLessThan(raw.byteLength / 4);
    // q=0이면 압축하지 않는다, 작은 응답·인증 경로는 그대로
    expect((await run('br;q=0, gzip;q=0')).r.headers['content-encoding']).toBeUndefined();
    const me = await h.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'accept-encoding': 'gzip, br', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'choi.jiwon@sae-a.test', password: 'test-pass-1234' }),
      });
    expect(me.statusCode).toBe(200);
    expect(me.headers['content-encoding']).toBeUndefined();
  });
});
