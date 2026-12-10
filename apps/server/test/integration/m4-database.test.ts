import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { createLogger } from '../../src/common/infra/logger.js';
import { createEditorProcessor } from '../../src/collab/document-processor.js';
import { bulkInsertRows } from '../../src/modules/databases/bulk.js';
import { loadProperties } from '../../src/modules/databases/db.repo.js';
import { getPage } from '../../src/modules/pages/page.repo.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  client,
  connectRt,
  login,
  openDoc,
  pageId,
  startHarness,
  until,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let kang: Session; // 공개 비멤버 (view)
let worker: ReturnType<typeof createJobRunner>;
let prodTs: string;

beforeAll(async () => {
  h = await startHarness({ storage: true, collabDebounceMs: 150 });
  ws = h.workspaceId;
  [park, choi, kang] = (await Promise.all(
    ['park.minsu', 'choi.jiwon', 'kang.dongwook'].map((u) => login(h, u)),
  )) as [Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
  prodTs = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '생산관리'`)).rows[0]
    .id;
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

type Db = {
  id: string;
  properties: Array<{ id: string; name: string; type: string; config: any }>;
  views: Array<{ id: string; type: string }>;
};
const newDb = async (
  s: Session = choi,
  body: object = { teamspaceId: prodTs, title: '테스트 DB' },
) => {
  const r = await s.api('POST', '/databases', body);
  if (r.status !== 201) throw new Error(`db ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.database as Db;
};
const prop = async (db: Db, name: string, type: string, config?: object) => {
  const r = await choi.api('POST', `/databases/${db.id}/properties`, {
    name,
    type,
    ...(config ? { config } : {}),
  });
  if (r.status !== 201) throw new Error(`prop ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.property as { id: string; config: any };
};
const query = (s: Session, db: Db, body: object = {}) =>
  s.api('POST', `/databases/${db.id}/query`, { viewId: db.views[0]!.id, ...body });
const titleOf = (db: Db) => db.properties.find((p) => p.type === 'title')!.id;
const row = async (db: Db, title: string, values: object = {}) => {
  const r = await choi.api('POST', `/databases/${db.id}/rows`, { title, values });
  if (r.status !== 201) throw new Error(`row ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.row as { id: string; values: Record<string, unknown> };
};

describe('DB-01 생성', () => {
  it('DB-01 새 DB = 제목 속성 + 표 보기 + 빈 행 3개, 트리에 보인다, 행은 트리에 없다', async () => {
    const r = await choi.api('POST', '/databases', { teamspaceId: prodTs, title: '설비 점검' });
    expect(r.status).toBe(201);
    const db = r.body.database as Db & { rowCount: number; isInline: boolean; canEdit: boolean };
    expect(db.properties).toHaveLength(1);
    expect(db.properties[0]).toMatchObject({ name: '이름', type: 'title' });
    expect(db.views).toMatchObject([{ type: 'table' }]);
    expect(db.rowCount).toBe(3);
    expect(db.isInline).toBe(false);
    expect(r.body.treeItem.kind).toBe('database');
    const tree = await choi.api('GET', `/teamspaces/${prodTs}/tree`);
    expect(tree.body.items.map((i: { id: string }) => i.id)).toContain(db.id);
    const rows = await h.conn.pool.query(`SELECT id FROM pages WHERE database_id = $1`, [db.id]);
    expect(tree.body.items.some((i: { id: string }) => rows.rows.some((x) => x.id === i.id))).toBe(
      false,
    );
    // 보기 권한자는 읽기만
    const k = await kang.api('GET', `/databases/${db.id}`);
    expect(k.status).toBe(200);
    expect(k.body.canEdit).toBe(false);
    expect((await kang.api('POST', `/databases/${db.id}/rows`, {})).status).toBe(403);
    expect((await kang.api('GET', `/databases/${uuidv7()}`)).status).toBe(404);
    // 일반 페이지 ID는 DB가 아니므로 404
    expect((await choi.api('GET', `/databases/${await pageId(h, '불량 유형')}`)).status).toBe(404);
  });

  it('DB-01 인라인 DB는 블록이 있는 페이지 아래 숨김 하위이고 그 페이지 권한을 상속한다', async () => {
    const host = await pageId(h, '품질 관리 매뉴얼');
    const db = (await newDb(choi, { inlineIn: host, view: 'board' })) as Db & {
      isInline: boolean;
      hostPageId: string;
    };
    expect(db.isInline).toBe(true);
    expect(db.hostPageId).toBe(host);
    expect(db.views[0]!.type).toBe('board');
    expect(db.properties.map((p) => p.type)).toEqual(['title', 'status']);
    const p = (await getPage(h.conn.db, ws, db.id))!;
    expect(p.parent_id).toBe(host);
    expect(p.inherit_path).toContain(host);
    const tree = await choi.api('GET', `/teamspaces/${prodTs}/tree?parentId=${host}`);
    expect(tree.body.items.map((i: { id: string }) => i.id)).not.toContain(db.id);
    expect((await kang.api('GET', `/databases/${db.id}`)).status).toBe(200);
    expect((await kang.api('POST', '/databases', { inlineIn: host })).status).toBe(403);
    // 호스트 페이지 접근을 잃으면 DB도 404
    const hidden = await pageId(h, '사고 대응 절차');
    expect((await kang.api('POST', '/databases', { inlineIn: hidden })).status).toBe(404);
  });

  it('DB-01 속성은 100개까지', async () => {
    const db = await newDb();
    for (let i = 1; i < 100; i++) await prop(db, `속성 ${i}`, 'text');
    const r = await choi.api('POST', `/databases/${db.id}/properties`, {
      name: '하나 더',
      type: 'text',
    });
    expect(r.status).toBe(400);
  }, 120_000);
});

describe('DB-02 속성', () => {
  it('DB-02 모든 타입의 값을 쓰고 읽는다, 잘못된 값·없는 옵션은 400, 생성·수정 속성은 행 메타에서', async () => {
    const db = await newDb();
    const sel = await prop(db, '분류', 'select', {
      options: [
        { id: 'a', name: '원단', color: 'blue' },
        { id: 'b', name: '봉제', color: 'red' },
      ],
    });
    const multi = await prop(db, '태그', 'multi_select', {
      options: [
        { id: 'x', name: '긴급', color: 'red' },
        { id: 'y', name: '검토', color: 'gray' },
      ],
    });
    const st = await prop(db, '상태', 'status');
    expect(st.config.options.map((o: { group: string }) => o.group)).toEqual([
      'todo',
      'in_progress',
      'done',
    ]);
    const num = await prop(db, '수량', 'number', { format: 'integer' });
    const date = await prop(db, '마감', 'date');
    const person = await prop(db, '담당', 'person');
    const check = await prop(db, '완료', 'checkbox');
    const url = await prop(db, '링크', 'url');
    const text = await prop(db, '메모', 'text');
    const ct = await prop(db, '만든 시각', 'created_time');
    const cb = await prop(db, '만든 사람', 'created_by');
    const values = {
      [sel.id]: 'a',
      [multi.id]: ['x', 'y'],
      [st.id]: st.config.options[1].id,
      [num.id]: 42,
      [date.id]: { start: '2026-12-24' },
      [person.id]: [park.userId],
      [check.id]: true,
      [url.id]: 'https://sae-a.com/x',
      [text.id]: '메모 내용',
    };
    const r = await row(db, '첫 행', values);
    for (const [k, v] of Object.entries(values)) expect(r.values[k]).toEqual(v);
    expect(r.values[ct.id]).toBeTruthy();
    expect(r.values[cb.id]).toBe(choi.userId);
    expect(r.values[titleOf(db)]).toBe('첫 행');
    const bad = [
      { [sel.id]: 'zzz' },
      { [num.id]: 'abc' },
      { [url.id]: 'javascript:alert(1)' },
      { [date.id]: { start: '24-12-2026' } },
      { [ct.id]: '2026-01-01' },
      { [uuidv7()]: 'x' },
    ];
    for (const b of bad)
      expect(
        (await choi.api('PATCH', `/databases/${db.id}/rows/${r.id}/values`, { values: b })).status,
        JSON.stringify(b),
      ).toBe(400);
  });

  it('DB-02 이름·순서·옵션 변경: 지운 옵션 값은 비우고 이름 바꾼 옵션은 반영된다', async () => {
    const db = await newDb();
    const sel = await prop(db, '분류', 'select', {
      options: [
        { id: 'a', name: '원단', color: 'blue' },
        { id: 'b', name: '봉제', color: 'red' },
      ],
    });
    const r1 = await row(db, '행1', { [sel.id]: 'a' });
    const r2 = await row(db, '행2', { [sel.id]: 'b' });
    const up = await choi.api('PATCH', `/databases/${db.id}/properties/${sel.id}`, {
      name: '구분',
      afterPropertyId: null,
      config: { options: [{ id: 'a', name: '원단(수입)', color: 'green' }] },
    });
    expect(up.status).toBe(200);
    expect(up.body.property.name).toBe('구분');
    const dbNow = (await choi.api('GET', `/databases/${db.id}`)).body;
    expect(dbNow.properties[0].id).toBe(sel.id); // 맨 앞으로
    const v = await h.conn.pool.query(
      'SELECT row_id, v_text FROM db_values WHERE property_id = $1',
      [sel.id],
    );
    expect(v.rows).toEqual([{ row_id: r1.id, v_text: '원단(수입)' }]);
    void r2;
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/properties/${sel.id}`, {
          config: {
            options: [
              { id: 'a', name: 'x', color: 'red' },
              { id: 'b', name: 'X', color: 'red' },
            ],
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (await choi.api('POST', `/databases/${db.id}/properties`, { name: '구분', type: 'text' }))
        .status,
    ).toBe(409);
  });

  it('DB-02 타입 변경: 비울 행 수 미리 보기 → worker 작업(진행 중 읽기 전용) → 변환 가능한 값 유지', async () => {
    const db = await newDb();
    const t = await prop(db, '수량', 'text');
    const rows = [];
    for (const v of ['12', '3,400', '많음']) rows.push(await row(db, v, { [t.id]: v }));
    const pre = await choi.api(
      'GET',
      `/databases/${db.id}/properties/${t.id}/convert-preview?type=number`,
    );
    expect(pre.body).toEqual({ total: 3, kept: 2, cleared: 1 });
    const rt = await connectRt(h, park);
    rt.send({ t: 'sub', pages: [db.id] });
    const c = await choi.api('POST', `/databases/${db.id}/properties/${t.id}/convert`, {
      type: 'number',
    });
    expect(c.status).toBe(202);
    expect(
      (await choi.api('GET', `/databases/${db.id}`)).body.properties.find(
        (p: { id: string }) => p.id === t.id,
      ).converting,
    ).toBe(true);
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/rows/${rows[0]!.id}/values`, {
          values: { [t.id]: '1' },
        })
      ).status,
    ).toBe(409);
    await worker.runner.runBatch(10);
    await rt.waitFor(
      (f) =>
        f.t === 'ev' &&
        f.type === 'db.schema_changed' &&
        f.data.reload &&
        f.data.properties?.[0]?.type === 'number',
    );
    rt.close();
    const q = await query(choi, db);
    const vals = q.body.rows.map(
      (r: { values: Record<string, unknown> }) => r.values[t.id] ?? null,
    );
    expect(vals.filter((x: unknown) => x !== null).sort()).toEqual([12, 3400]);
    expect(
      (
        await choi.api('POST', `/databases/${db.id}/properties/${titleOf(db)}/convert`, {
          type: 'text',
        })
      ).status,
    ).toBe(400);
  });

  it('DB-02 삭제한 속성은 30일 안에 복원한다 (값 그대로)', async () => {
    const db = await newDb();
    const t = await prop(db, '메모', 'text');
    const r = await row(db, '행', { [t.id]: '남는 값' });
    expect((await choi.api('DELETE', `/databases/${db.id}/properties/${t.id}`)).status).toBe(200);
    expect((await choi.api('DELETE', `/databases/${db.id}/properties/${titleOf(db)}`)).status).toBe(
      400,
    );
    expect(
      (await choi.api('GET', `/databases/${db.id}`)).body.properties.map(
        (p: { id: string }) => p.id,
      ),
    ).not.toContain(t.id);
    const del = await choi.api('GET', `/databases/${db.id}/properties/deleted`);
    expect(del.body.items[0]).toMatchObject({ id: t.id, name: '메모' });
    await prop(db, '메모', 'number'); // 같은 이름을 다시 쓸 수 있다
    const res = await choi.api('POST', `/databases/${db.id}/properties/${t.id}/restore`);
    expect(res.status).toBe(200);
    expect(res.body.property.name).toBe('메모 (2)');
    const q = await query(choi, db);
    expect(q.body.rows.find((x: { id: string }) => x.id === r.id).values[t.id]).toBe('남는 값');
    await h.conn.pool.query(
      `UPDATE db_properties SET deleted_at = now() - interval '31 days' WHERE id = $1`,
      [t.id],
    );
    expect((await choi.api('POST', `/databases/${db.id}/properties/${t.id}/restore`)).status).toBe(
      404,
    );
  });
});

describe('DB-03·05 표 보기 조회', () => {
  let db: Db;
  let num: { id: string };
  let sel: { id: string };
  let person: { id: string };
  let date: { id: string };
  let check: { id: string };
  let text: { id: string };
  beforeAll(async () => {
    db = await newDb(choi, { teamspaceId: prodTs, title: '생산 계획' });
    await choi.api('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'delete',
      rowIds: (await query(choi, db)).body.rows.map((r: { id: string }) => r.id),
    });
    num = await prop(db, '수량', 'number');
    sel = await prop(db, '라인', 'select', {
      options: [
        { id: 'l1', name: 'A라인', color: 'blue' },
        { id: 'l2', name: 'B라인', color: 'green' },
      ],
    });
    person = await prop(db, '담당', 'person');
    date = await prop(db, '마감', 'date');
    check = await prop(db, '확정', 'checkbox');
    text = await prop(db, '메모', 'text');
    const data: Array<
      [string, number | null, string | null, string[] | null, string | null, boolean, string | null]
    > = [
      ['셔츠 A', 100, 'l1', [park.userId], '2026-12-01', true, '긴급 오더'],
      ['셔츠 B', 250, 'l2', [choi.userId], '2026-12-20', false, null],
      ['바지 A', 50, 'l1', [choi.userId, park.userId], '2027-01-05', true, '샘플 확인'],
      ['바지 B', null, null, null, null, false, '긴급 아님'],
    ];
    for (const [t, n, s, p, d, c, m] of data)
      await row(db, t, {
        ...(n !== null ? { [num.id]: n } : {}),
        ...(s ? { [sel.id]: s } : {}),
        ...(p ? { [person.id]: p } : {}),
        ...(d ? { [date.id]: { start: d } } : {}),
        [check.id]: c,
        ...(m ? { [text.id]: m } : {}),
      });
  });
  const titles = (r: { body: { rows: Array<{ title: string }> } }) =>
    r.body.rows.map((x) => x.title);
  const f = (conditions: object[], op = 'and') => ({ overrides: { filter: { op, conditions } } });

  it('DB-05 타입별 필터, AND/OR 1단계 그룹', async () => {
    expect(
      titles(await query(choi, db, f([{ propertyId: num.id, operator: 'gt', value: 80 }]))),
    ).toEqual(['셔츠 A', '셔츠 B']);
    expect(
      titles(await query(choi, db, f([{ propertyId: num.id, operator: 'is_empty' }]))),
    ).toEqual(['바지 B']);
    expect(
      titles(await query(choi, db, f([{ propertyId: sel.id, operator: 'equals', value: 'l1' }]))),
    ).toEqual(['셔츠 A', '바지 A']);
    expect(
      titles(await query(choi, db, f([{ propertyId: person.id, operator: 'is_me' }]))),
    ).toEqual(['셔츠 B', '바지 A']);
    expect(
      titles(await query(park, db, f([{ propertyId: person.id, operator: 'is_me' }]))),
    ).toEqual(['셔츠 A', '바지 A']);
    expect(
      titles(
        await query(
          choi,
          db,
          f([{ propertyId: date.id, operator: 'before', value: '2026-12-31' }]),
        ),
      ),
    ).toEqual(['셔츠 A', '셔츠 B']);
    expect(
      titles(
        await query(choi, db, f([{ propertyId: check.id, operator: 'equals', value: false }])),
      ),
    ).toEqual(['셔츠 B', '바지 B']);
    expect(
      titles(
        await query(choi, db, f([{ propertyId: text.id, operator: 'contains', value: '긴급' }])),
      ),
    ).toEqual(['셔츠 A', '바지 B']);
    expect(
      titles(
        await query(
          choi,
          db,
          f([{ propertyId: titleOf(db), operator: 'starts_with', value: '바지' }]),
        ),
      ),
    ).toEqual(['바지 A', '바지 B']);
    // (라인 = A OR 수량 > 200) AND 확정
    const g = await query(choi, db, {
      overrides: {
        filter: {
          op: 'and',
          conditions: [
            {
              op: 'or',
              conditions: [
                { propertyId: sel.id, operator: 'equals', value: 'l1' },
                { propertyId: num.id, operator: 'gt', value: 200 },
              ],
            },
            { propertyId: check.id, operator: 'equals', value: true },
          ],
        },
      },
    });
    expect(titles(g)).toEqual(['셔츠 A', '바지 A']);
    // 허용하지 않는 조건·다른 DB 속성은 400
    expect(
      (await query(choi, db, f([{ propertyId: num.id, operator: 'contains', value: 'x' }]))).status,
    ).toBe(400);
    expect(
      (await query(choi, db, f([{ propertyId: uuidv7(), operator: 'is_empty' }]))).status,
    ).toBe(400);
    expect(
      (
        await query(
          choi,
          db,
          f([{ propertyId: num.id, operator: 'gt', value: '1; DROP TABLE pages' }]),
        )
      ).status,
    ).toBe(400);
  });

  it('DB-05 다중 정렬(옵션 순서·빈 값 끝), 그룹별 개수', async () => {
    const s = await query(choi, db, {
      overrides: {
        sorts: [
          { propertyId: sel.id, dir: 'asc' },
          { propertyId: num.id, dir: 'desc' },
        ],
      },
    });
    expect(titles(s)).toEqual(['셔츠 A', '바지 A', '셔츠 B', '바지 B']);
    const g = await query(choi, db, { overrides: { groupBy: sel.id } });
    expect(g.body.groups).toEqual([
      { key: 'l1', count: 2 },
      { key: 'l2', count: 1 },
      { key: null, count: 1 },
    ]);
    expect(g.body.rows[0].groupKey).toBe('l1');
    expect(
      titles(await query(choi, db, { overrides: { groupBy: sel.id }, groupKey: null })),
    ).toEqual(['바지 B']);
  });

  it('DB-03 계산 행(개수·빈 값·합계·평균)과 100행 커서', async () => {
    const r = await query(choi, db, {
      overrides: { calcs: { [num.id]: 'sum', [text.id]: 'empty', [titleOf(db)]: 'count' } },
    });
    expect(r.body.total).toBe(4);
    expect(r.body.calcs[num.id]).toBe(400);
    expect(r.body.calcs[text.id]).toBe(1);
    expect(r.body.calcs[titleOf(db)]).toBe(4);
    expect(
      (await query(choi, db, { overrides: { calcs: { [num.id]: 'avg' } } })).body.calcs[num.id],
    ).toBeCloseTo(133.33, 1);
    const p1 = await query(choi, db, { limit: 3 });
    expect(p1.body.rows).toHaveLength(3);
    const p2 = await query(choi, db, { limit: 3, cursor: p1.body.nextCursor });
    expect(p2.body.rows).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(p1.body.users[park.userId].name).toBe('박민수');
  });

  it('DB-05 보기 설정은 저장되어 모두에게 같고, 편집 미만은 overrides로 임시 적용만 (저장 안 됨)', async () => {
    const v = await choi.api('POST', `/databases/${db.id}/views`, {
      name: 'A라인',
      type: 'table',
      config: {
        filter: {
          op: 'and',
          conditions: [{ propertyId: sel.id, operator: 'equals', value: 'l1' }],
        },
        visibleProps: [titleOf(db), num.id],
      },
    });
    expect(v.status).toBe(201);
    const vid = v.body.view.id;
    expect(titles(await kang.api('POST', `/databases/${db.id}/query`, { viewId: vid }))).toEqual([
      '셔츠 A',
      '바지 A',
    ]);
    // 보기 권한자 임시 정렬 → 결과에만, 보기 설정은 그대로
    const tmp = await kang.api('POST', `/databases/${db.id}/query`, {
      viewId: vid,
      overrides: { sorts: [{ propertyId: num.id, dir: 'asc' }] },
    });
    expect(titles(tmp)).toEqual(['바지 A', '셔츠 A']);
    expect(
      (await kang.api('PATCH', `/databases/${db.id}/views/${vid}`, { name: 'x' })).status,
    ).toBe(403);
    expect(
      (await choi.api('GET', `/databases/${db.id}`)).body.views.find(
        (x: { id: string }) => x.id === vid,
      ).config.sorts,
    ).toBeUndefined();
    // 복제·이름 변경·순서·삭제
    const dup = await choi.api('POST', `/databases/${db.id}/views`, {
      name: 'A라인 사본',
      type: 'table',
      duplicateOf: vid,
    });
    expect(dup.body.view.config.filter.conditions[0].value).toBe('l1');
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/views/${dup.body.view.id}`, {
          name: '복사본',
          type: 'board',
          config: { boardGroupProp: sel.id },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/views/${vid}`, {
          config: { boardGroupProp: text.id },
        })
      ).status,
    ).toBe(200); // 표 보기는 보드 설정을 안 쓴다
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/views/${vid}`, {
          type: 'board',
          config: { boardGroupProp: text.id },
        })
      ).status,
    ).toBe(400);
    const all = (await choi.api('GET', `/databases/${db.id}`)).body.views.map(
      (x: { id: string }) => x.id,
    );
    expect(
      (await choi.api('PUT', `/databases/${db.id}/views/order`, { viewIds: [...all].reverse() }))
        .status,
    ).toBe(200);
    expect(
      (await choi.api('GET', `/databases/${db.id}`)).body.views.map((x: { id: string }) => x.id),
    ).toEqual([...all].reverse());
    expect(
      (await choi.api('PUT', `/databases/${db.id}/views/order`, { viewIds: [all[0]] })).status,
    ).toBe(400);
    expect((await choi.api('DELETE', `/databases/${db.id}/views/${dup.body.view.id}`)).status).toBe(
      200,
    );
  });

  it('DB-03 행 위치 지정, 일괄 변경·삭제(휴지통)', async () => {
    const first = (await query(choi, db)).body.rows[0];
    const r = await choi.api('POST', `/databases/${db.id}/rows`, {
      title: '중간 행',
      afterRowId: first.id,
    });
    expect(titles(await query(choi, db))[1]).toBe('중간 행');
    const b = await choi.api('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'update',
      rowIds: [r.body.row.id, first.id],
      values: { [num.id]: 7 },
    });
    expect(b.body.count).toBe(2);
    const q = await query(choi, db);
    expect(
      q.body.rows.filter((x: { values: Record<string, unknown> }) => x.values[num.id] === 7),
    ).toHaveLength(2);
    const d = await choi.api('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'delete',
      rowIds: [r.body.row.id],
    });
    expect(d.body.count).toBe(1);
    expect(titles(await query(choi, db))).not.toContain('중간 행');
    const trashed = (
      await h.conn.pool.query('SELECT deleted_at, trash_origin FROM pages WHERE id = $1', [
        r.body.row.id,
      ])
    ).rows[0];
    expect(trashed.deleted_at).not.toBeNull();
    expect(trashed.trash_origin.parentId).toBe(db.id);
  });
});

describe('DB-04 보드', () => {
  it('DB-04 상태로 열을 나누고(빈 열 포함), 카드를 끌면 값과 열 안 순서가 함께 바뀐다', async () => {
    const db = await newDb(choi, { teamspaceId: prodTs, title: '보드 DB', view: 'board' });
    const st = db.properties.find((p) => p.type === 'status')!;
    const [todo, doing] = st.config.options.map((o: { id: string }) => o.id);
    const rows = (await query(choi, db)).body.rows;
    const g = await query(choi, db);
    expect(g.body.groups).toEqual([
      { key: todo, count: 0 },
      { key: doing, count: 0 },
      { key: st.config.options[2].id, count: 0 },
      { key: null, count: 3 },
    ]);
    const rt = await connectRt(h, park);
    rt.send({ t: 'sub', pages: [db.id] });
    const vid = db.views[0]!.id;
    const m1 = await choi.api('POST', `/databases/${db.id}/views/${vid}/move-row`, {
      rowId: rows[0].id,
      groupKey: doing,
    });
    expect(m1.status).toBe(200);
    expect(m1.body.row.values[st.id]).toBe(doing);
    await choi.api('POST', `/databases/${db.id}/views/${vid}/move-row`, {
      rowId: rows[1].id,
      groupKey: doing,
      beforeRowId: rows[0].id,
    });
    const ev = await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'db.row_updated' && f.data.order?.rowId === rows[1].id,
    );
    expect(ev.data.changes[st.id]).toBe(doing);
    rt.close();
    const col = await query(choi, db, { groupKey: doing });
    expect(col.body.rows.map((r: { id: string }) => r.id)).toEqual([rows[1].id, rows[0].id]);
    // 새 카드를 열에 바로 추가
    const add = await choi.api('POST', `/databases/${db.id}/rows`, {
      title: '새 카드',
      viewId: vid,
      groupKey: todo,
    });
    expect(add.body.row.values[st.id]).toBe(todo);
  });
});

describe('DB-06·07 행 = 페이지, 셀 편집', () => {
  it('DB-07 셀은 LWW, 구독자에게 db.row_updated, 제목 셀은 행 페이지 제목·공동 편집 제목과 같다', async () => {
    const db = await newDb();
    const t = await prop(db, '메모', 'text');
    const r = await row(db, '원래 제목');
    const rt = await connectRt(h, park);
    rt.send({ t: 'sub', pages: [db.id] });
    await choi.api('PATCH', `/databases/${db.id}/rows/${r.id}/values`, {
      values: { [t.id]: '첫 값' },
    });
    await park.api('PATCH', `/databases/${db.id}/rows/${r.id}/values`, {
      values: { [t.id]: '나중 값' },
    });
    const ev = await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'db.row_updated' && f.data.changes[t.id] === '나중 값',
    );
    expect(ev.data.updatedBy).toBe(park.userId);
    expect(
      (await query(choi, db)).body.rows.find((x: { id: string }) => x.id === r.id).values[t.id],
    ).toBe('나중 값');
    // 제목 셀 → pages.title + collab 제목
    const doc = await openDoc(h, choi, r.id);
    await choi.api('PATCH', `/databases/${db.id}/rows/${r.id}/values`, {
      values: { [titleOf(db)]: '셀에서 바꾼 제목' },
    });
    await until(
      () => doc.doc.getText('title').toString() === '셀에서 바꾼 제목',
      5000,
      'collab title',
    );
    expect((await choi.api('GET', `/pages/${r.id}`)).body.title).toBe('셀에서 바꾼 제목');
    // collab에서 바꾸면 기존 경로(page.updated)로 DB 조회에도 반영
    doc.doc.getText('title').insert(doc.doc.getText('title').length, '!');
    await until(
      async () =>
        (await query(choi, db)).body.rows.find((x: { id: string }) => x.id === r.id)?.title ===
        '셀에서 바꾼 제목!',
      5000,
      'row title',
    );
    doc.destroy();
    rt.close();
  });

  it('DB-06 행은 검색(DB 텍스트 포함)·멘션 후보에 나오고, 행 템플릿(TPL-03)은 본문·기본값($me·$today)을 채운다', async () => {
    const db = await newDb();
    const t = await prop(db, '메모', 'text');
    const person = await prop(db, '담당', 'person');
    const date = await prop(db, '날짜', 'date');
    await row(db, '검색되는 행', { [t.id]: '자카드원사 입고' });
    const s = await kang.api('POST', '/search', { q: '자카드원사' });
    expect(s.body.items.map((i: { page: { title: string } }) => i.page.title)).toContain(
      '검색되는 행',
    );
    const m = await choi.api('GET', '/mentions/suggest?q=검색되는');
    expect(m.body.pages.map((p: { title: string }) => p.title)).toContain('검색되는 행');
    const tpl = await choi.api('POST', `/databases/${db.id}/row-templates`, {
      name: '점검 기록',
      isDefault: true,
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '점검자: {{나}}' }] }],
      },
      defaultValues: { [person.id]: '$me', [date.id]: '$today', [t.id]: '정기 점검' },
    });
    expect(tpl.status).toBe(201);
    expect(
      (
        await choi.api('POST', `/databases/${db.id}/row-templates`, {
          name: 'x',
          defaultValues: { [t.id]: '$me' },
        })
      ).status,
    ).toBe(400);
    const r = await kang.api('GET', `/databases/${db.id}/row-templates`);
    expect(r.body.items[0]).toMatchObject({ name: '점검 기록', isDefault: true });
    const nr = (await choi.api('POST', `/databases/${db.id}/rows`, { title: '템플릿 행' })).body
      .row;
    expect(nr.values[person.id]).toEqual([choi.userId]);
    expect((nr.values[date.id] as { start: string }).start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(nr.values[t.id]).toBe('정기 점검');
    const page = await choi.api('GET', `/pages/${nr.id}`);
    expect(JSON.stringify(page.body.contentJson)).toContain('점검자: 최지원');
    const plain = (
      await choi.api('POST', `/databases/${db.id}/rows`, { title: '빈 행', templateId: null })
    ).body.row;
    expect(plain.values[t.id]).toBeUndefined();
    expect(
      (
        await choi.api('PATCH', `/databases/${db.id}/row-templates/${tpl.body.id}`, {
          isDefault: false,
        })
      ).body.isDefault,
    ).toBe(false);
    expect(
      (await choi.api('DELETE', `/databases/${db.id}/row-templates/${tpl.body.id}`)).status,
    ).toBe(204);
  });

  it('PAGE-05 DB를 복제하면 속성·값·보기·행 템플릿이 함께 복사된다', async () => {
    const db = await newDb(choi, { teamspaceId: prodTs, title: '복제 원본' });
    const sel = await prop(db, '분류', 'select', {
      options: [{ id: 'a', name: '원단', color: 'blue' }],
    });
    const r = await row(db, '값 있는 행', { [sel.id]: 'a' });
    await choi.api('POST', `/databases/${db.id}/views`, {
      name: '분류별',
      type: 'board',
      config: { boardGroupProp: sel.id },
    });
    await choi.api('POST', `/databases/${db.id}/row-templates`, {
      name: 't',
      defaultValues: { [sel.id]: 'a' },
    });
    const d = await park.api('POST', `/pages/${db.id}/duplicate`, { includeChildren: false });
    expect(d.status).toBe(200);
    const copy = (await park.api('GET', `/databases/${d.body.treeItem.id}`)).body;
    expect(copy.properties.map((p: { name: string }) => p.name)).toEqual(['이름', '분류']);
    const csel = copy.properties.find((p: { name: string }) => p.name === '분류');
    expect(csel.id).not.toBe(sel.id);
    expect(
      copy.views.find((v: { name: string }) => v.name === '분류별').config.boardGroupProp,
    ).toBe(csel.id);
    const rows = (
      await park.api('POST', `/databases/${copy.id}/query`, { viewId: copy.views[0].id })
    ).body.rows;
    const cr = rows.find((x: { title: string }) => x.title === '값 있는 행');
    expect(cr.id).not.toBe(r.id);
    expect(cr.values[csel.id]).toBe('a');
    const tpl = (await park.api('GET', `/databases/${copy.id}/row-templates`)).body.items[0];
    expect(Object.keys(tpl.defaultValues)).toEqual([csel.id]);
  });
});

describe('DB-08 CSV', () => {
  const csvBody =
    '\uFEFF이름,수량,라인,마감,확정\r\n셔츠,10,A라인,2026-12-01,예\r\n"바지, 긴",20,B라인,2026-12-02,아니오\r\n"따옴표 ""안""",,A라인,,\r\n';
  const upload = (s: Session, body: string) =>
    client(h, s.token)('POST', '/databases/csv-uploads', body, { 'content-type': 'text/csv' });

  it('DB-08 올리면 첫 줄 = 속성 이름, 타입 추정 미리 보기 → 확인한 타입으로 새 DB', async () => {
    const up = await upload(choi, csvBody);
    expect(up.status).toBe(201);
    expect(up.body.rowCount).toBe(3);
    expect(up.body.columns.map((c: { name: string; type: string }) => [c.name, c.type])).toEqual([
      ['이름', 'text'],
      ['수량', 'number'],
      ['라인', 'select'],
      ['마감', 'date'],
      ['확정', 'checkbox'],
    ]);
    // 다른 사람은 그 uploadId를 쓸 수 없다
    expect(
      (
        await park.api('POST', '/databases/import', {
          uploadId: up.body.uploadId,
          teamspaceId: prodTs,
          titleIndex: 0,
          columns: [],
        })
      ).status,
    ).toBe(404);
    const imp = await choi.api('POST', '/databases/import', {
      uploadId: up.body.uploadId,
      teamspaceId: prodTs,
      title: 'CSV 가져옴',
      titleIndex: 0,
      columns: up.body.columns.slice(1).map((c: { index: number; name: string; type: string }) => ({
        index: c.index,
        name: c.name,
        type: c.type,
      })),
    });
    expect(imp.status).toBe(201);
    expect(imp.body).toMatchObject({ mode: 'done', rows: 3 });
    const db = (await choi.api('GET', `/databases/${imp.body.databaseId}`)).body;
    const by = (n: string) => db.properties.find((p: { name: string }) => p.name === n).id;
    const rows = (await query(choi, db)).body.rows;
    expect(rows.map((r: { title: string }) => r.title)).toEqual([
      '셔츠',
      '바지, 긴',
      '따옴표 "안"',
    ]);
    expect(rows[0].values[by('수량')]).toBe(10);
    expect(rows[1].values[by('마감')]).toEqual({ start: '2026-12-02' });
    expect(rows[0].values[by('확정')]).toBe(true);
    expect(rows[1].values[by('확정')]).toBeUndefined();
    const opt = db.properties.find((p: { name: string }) => p.name === '라인').config.options;
    expect(opt.map((o: { name: string }) => o.name)).toEqual(['A라인', 'B라인']);
    // 기존 DB에 열 매핑으로 추가
    const up2 = await upload(choi, '제목,값\r\n추가 행,99\r\n');
    const app = await choi.api('POST', `/databases/${db.id}/import`, {
      uploadId: up2.body.uploadId,
      mapping: [
        { index: 0, propertyId: by('이름') },
        { index: 1, propertyId: by('수량') },
      ],
    });
    expect(app.body).toMatchObject({ mode: 'done', rows: 1 });
    const after = (await query(choi, db)).body.rows;
    expect(after.find((r: { title: string }) => r.title === '추가 행').values[by('수량')]).toBe(99);
  });

  it('DB-08 내보내기는 보기 기준(필터·정렬·보이는 속성), UTF-8 BOM, 수식 주입 방지', async () => {
    const db = await newDb();
    const t = await prop(db, '메모', 'text');
    const n = await prop(db, '수량', 'number');
    await row(db, '나중', { [t.id]: '=HYPERLINK("x")', [n.id]: 2 });
    await row(db, '먼저', { [t.id]: '쉼표, 있음', [n.id]: -1 });
    const v = await choi.api('POST', `/databases/${db.id}/views`, {
      name: '내보내기',
      type: 'table',
      config: {
        sorts: [{ propertyId: n.id, dir: 'asc' }],
        visibleProps: [titleOf(db), t.id, n.id],
        filter: { op: 'and', conditions: [{ propertyId: n.id, operator: 'is_not_empty' }] },
      },
    });
    const r = await h.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: `/api/v1/databases/${db.id}/export.csv?viewId=${v.body.view.id}`,
        headers: { authorization: `Bearer ${kang.token}` },
      });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.body.charCodeAt(0)).toBe(0xfeff);
    expect(r.body.slice(1).split('\r\n')).toEqual([
      '이름,메모,수량',
      '먼저,"쉼표, 있음",-1',
      `나중,"'=HYPERLINK(""x"")",2`,
      '',
    ]);
  });

  it('DB-08 1만 행이 넘으면 worker 작업(202) + job.completed + 완료 알림(job_done csv_import)', async () => {
    const lines = ['이름,번호', ...Array.from({ length: 10_001 }, (_, i) => `행 ${i},${i}`)].join(
      '\n',
    );
    const up = await upload(choi, lines);
    const t0 = Date.now();
    const imp = await choi.api('POST', '/databases/import', {
      uploadId: up.body.uploadId,
      private: true,
      titleIndex: 0,
      columns: [{ index: 1, name: '번호', type: 'number' }],
    });
    // QA3: 작업으로 넘기면 202 (바로 끝나면 201)
    expect(imp.status).toBe(202);
    expect(imp.body.mode).toBe('job');
    const rt = await connectRt(h, choi);
    await worker.runner.runBatch(5);
    const ev = await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'job.completed' && f.data.jobId === imp.body.jobId,
      60_000,
    );
    console.log(`DB-08 csv import 10001 rows: ${Date.now() - t0}ms`);
    expect(ev.data.result).toMatchObject({ mode: 'done', rows: 10_001 });
    // QA3 DB-08 완료 알림: 본인 job_done(csv_import), 페이지 = 만든 DB, 이벤트로도 받는다
    const noti = await rt.waitFor(
      (f) =>
        f.t === 'ev' &&
        f.type === 'notification.created' &&
        f.data.notification.data.jobId === imp.body.jobId,
    );
    expect(noti.data.notification).toMatchObject({
      type: 'job_done',
      pageId: ev.data.result.databaseId,
      data: { jobKind: 'csv_import', jobStatus: 'done' },
    });
    rt.close();
    const list = await choi.api('GET', '/notifications');
    expect(
      list.body.items.filter((n: { data: { jobId?: string } }) => n.data.jobId === imp.body.jobId),
    ).toHaveLength(1);
  }, 180_000);
});

describe('DB-03 성능', () => {
  it('DB-03 행 5,000개 표 첫 화면 조회 p95 (쿼리 기준) 1초 이하', async () => {
    const db = await newDb(choi, { teamspaceId: prodTs, title: '성능 DB' });
    const n = await prop(db, '수량', 'number');
    const s = await prop(db, '라인', 'select', {
      options: [
        { id: 'l1', name: 'A', color: 'blue' },
        { id: 'l2', name: 'B', color: 'red' },
      ],
    });
    const t = await prop(db, '메모', 'text');
    const d = await prop(db, '마감', 'date');
    const p = await prop(db, '담당', 'person');
    const dbPage = (await getPage(h.conn.db, ws, db.id))!;
    const props = await loadProperties(h.conn.db, ws, db.id);
    const byId = (id: string) => props.find((x) => x.id === id)!;
    const t0 = Date.now();
    await h.conn.db.transaction(async (tx) => {
      await bulkInsertRows(
        tx,
        ws,
        dbPage,
        createEditorProcessor(),
        Array.from({ length: 5000 }, (_, i) => ({
          title: `행 ${i}`,
          values: [
            [byId(n.id), i % 997],
            [byId(s.id), i % 2 ? 'l1' : 'l2'],
            [byId(t.id), `메모 ${i}`],
            [byId(d.id), { start: `2026-${String((i % 12) + 1).padStart(2, '0')}-15` }],
            [byId(p.id), [i % 3 ? choi.userId : park.userId]],
          ],
        })),
        choi.userId,
      );
    });
    const seedMs = Date.now() - t0;
    const body = {
      overrides: {
        sorts: [
          { propertyId: d.id, dir: 'asc' },
          { propertyId: n.id, dir: 'desc' },
        ],
        filter: {
          op: 'and',
          conditions: [{ propertyId: t.id, operator: 'contains', value: '메모' }],
        },
        calcs: { [n.id]: 'sum' },
      },
    };
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const s0 = performance.now();
      const r = await query(choi, db, body);
      times.push(performance.now() - s0);
      expect(r.body.rows).toHaveLength(100);
      expect(r.body.total).toBe(5000);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    const groupT0 = performance.now();
    await query(choi, db, { overrides: { groupBy: s.id } });
    const groupMs = performance.now() - groupT0;
    console.log(
      `DB-03 perf: seed 5000 rows ${seedMs}ms, query p50 ${times[10]!.toFixed(0)}ms p95 ${p95.toFixed(0)}ms, group ${groupMs.toFixed(0)}ms`,
    );
    expect(p95).toBeLessThan(1000);
  }, 180_000);
});
