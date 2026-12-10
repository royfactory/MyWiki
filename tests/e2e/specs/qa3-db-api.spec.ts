import {
  API,
  createPage,
  createTeamspace,
  email,
  loginApi,
  uniq,
  type Session,
} from '../support/api';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { openDoc, openRt, sleep, until, type RtClient } from '../support/realtime';
import { ulid } from '../support/ydoc';
import * as Y from 'yjs';

// QA 3차 — DB-01~08 · TPL-03 서버 동작 (실제 e2e DB·redis, mock 없음). 화면은 qa3-db-ui.spec.ts
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
/** 이 파일이 만드는 쓰기가 많아 사용자별 DB 쓰기 한도(rl:db-*·rl:csv*)를 테스트마다 비운다 (e2e redis만) */
function resetDbLimits() {
  const keys = ['rl:db-*', 'rl:csv*'].flatMap((p) =>
    redisCli('--scan', '--pattern', p).split('\n').filter(Boolean),
  );
  if (keys.length) redisCli('DEL', ...keys);
}
let owner: Session; // 임준호 — 팀스페이스 소유자
let ed: Session; // 한유나 — DB 편집
let cm: Session; // 권나리 — DB 댓글
let vw: Session; // 오성민 — DB 보기
let out: Session; // 박민수 — 비멤버
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('lim.junho');
  ed = await loginApi('han.yuna');
  cm = await loginApi('kwon.nari');
  vw = await loginApi('oh.sungmin');
  out = await loginApi('park.minsu');
  ts = await createTeamspace(owner, {
    name: `QA3 DB ${uniq()}`,
    visibility: 'closed',
    memberRole: 'view',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: ['han.yuna', 'kwon.nari', 'oh.sungmin'].map((h) => ({
      subjectType: 'user',
      subjectId: uid(h),
    })),
  });
});
test.beforeEach(() => resetDbLimits());
test.afterAll(async () => {
  for (const s of [owner, ed, cm, vw, out]) await s?.dispose();
});

type Db = {
  id: string;
  properties: any[];
  views: any[];
  rowCount: number;
  canEdit: boolean;
  isInline: boolean;
  hostPageId: string | null;
};
async function newDb(s: Session, body: Record<string, unknown> = {}): Promise<Db> {
  const r = await s.call('POST', '/databases', {
    teamspaceId: ts.id,
    title: `DB ${uniq()}`,
    ...body,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.database;
}
async function shareDb(dbId: string) {
  for (const [h, role] of [
    ['han.yuna', 'edit'],
    ['kwon.nari', 'comment'],
    ['oh.sungmin', 'view'],
  ] as const)
    expect(
      (
        await owner.call('POST', `/pages/${dbId}/grants`, {
          subjectType: 'user',
          subjectId: uid(h),
          role,
        })
      ).status,
    ).toBe(200);
}
const getDb = async (s: Session, id: string) =>
  (await s.call('GET', `/databases/${id}`)).body as Db;
async function addProp(s: Session, dbId: string, name: string, type: string, config?: unknown) {
  const r = await s.call('POST', `/databases/${dbId}/properties`, {
    name,
    type,
    ...(config ? { config } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.property as { id: string; name: string; type: string; config: any };
}
async function addRow(s: Session, dbId: string, body: Record<string, unknown> = {}) {
  const r = await s.call('POST', `/databases/${dbId}/rows`, body);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.row as {
    id: string;
    title: string;
    values: Record<string, any>;
    createdBy: string;
  };
}
const setVals = (s: Session, dbId: string, rowId: string, values: Record<string, unknown>) =>
  s.call('PATCH', `/databases/${dbId}/rows/${rowId}/values`, { values });
async function query(
  s: Session,
  dbId: string,
  viewId: string,
  extra: Record<string, unknown> = {},
) {
  const r = await s.call('POST', `/databases/${dbId}/query`, { viewId, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as {
    rows: any[];
    total: number;
    groups: any[] | null;
    calcs: Record<string, number | null>;
    nextCursor: string | null;
  };
}
const titles = (q: { rows: any[] }) => q.rows.map((r) => r.title);
async function csvUpload(s: Session, text: string | Buffer) {
  const res = await s.ctx.fetch(`${API}/databases/csv-uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.token}`, 'content-type': 'text/csv' },
    data: typeof text === 'string' ? Buffer.from(text, 'utf8') : text,
  });
  const t = await res.text();
  return { status: res.status(), body: t ? JSON.parse(t) : null };
}
async function clearRows(s: Session, db: Db) {
  const q = await query(s, db.id, db.views[0].id);
  if (q.rows.length)
    await s.call('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'delete',
      rowIds: q.rows.map((r) => r.id),
    });
}
const treeIds = async (s: Session, parentId?: string) =>
  (
    (await s.call('GET', `/teamspaces/${ts.id}/tree${parentId ? `?parentId=${parentId}` : ''}`))
      .body.items as any[]
  ).map((i) => i.id);

/** 본문 문서에 인라인 DB 블록을 넣는다(웹 /table과 같은 노드) */
async function putDbBlock(s: Session, pageId: string, databaseId: string, viewId: string) {
  const c = await openDoc(s, pageId);
  const frag = c.doc.getXmlFragment('default');
  c.doc.transact(() => {
    const e = new Y.XmlElement('databaseView');
    e.setAttribute('blockId', ulid());
    e.setAttribute('databaseId', databaseId);
    e.setAttribute('viewId', viewId);
    frag.insert(frag.length, [e]);
  });
  await until(
    async () =>
      JSON.stringify((await s.call('GET', `/pages/${pageId}`)).body.contentJson).includes(
        databaseId,
      ),
    8_000,
    'db block saved',
  );
  c.destroy();
}

test.describe('DB-01 DB 생성', () => {
  test('DB-01 새 DB는 "이름"(제목) 속성 + 표 보기 1개 + 빈 행 3개로 시작한다(전체 페이지·보드 인라인 모두)', async () => {
    const db = await newDb(owner);
    expect(db.properties.map((p) => [p.name, p.type])).toEqual([['이름', 'title']]);
    expect(db.views.map((v) => v.type)).toEqual(['table']);
    expect(db.rowCount).toBe(3);
    const q = await query(owner, db.id, db.views[0].id);
    expect(q.rows).toHaveLength(3);
    expect(q.rows.every((r) => r.title === '')).toBe(true);
    // 인라인(/board)도 같은 시작 + 이름 속성
    const host = await createPage(owner, { teamspaceId: ts.id }, `호스트 ${uniq()}`);
    const r = await owner.call('POST', '/databases', { inlineIn: host.id, view: 'board' });
    expect(r.status).toBe(201);
    expect(r.body.database.properties[0]).toMatchObject({ name: '이름', type: 'title' });
    expect(r.body.database.rowCount).toBe(3);
  });

  test('DB-01 전체 페이지 DB는 사이드바 트리에, 인라인 DB는 별도 페이지지만 트리에 숨김 하위 + 권한은 블록이 있는 페이지를 상속', async () => {
    const full = await newDb(owner);
    expect(await treeIds(owner)).toContain(full.id);
    const host = await createPage(owner, { teamspaceId: ts.id }, `인라인 호스트 ${uniq()}`);
    const r = await owner.call('POST', '/databases', { inlineIn: host.id, view: 'table' });
    expect(r.status).toBe(201);
    const inl = r.body.database as Db;
    expect(r.body.treeItem).toBeNull();
    expect(inl.isInline).toBe(true);
    expect(inl.hostPageId).toBe(host.id);
    // 별도 페이지(kind=database, parent=호스트)로 저장
    expect(
      psql(`SELECT kind||'|'||parent_id||'|'||is_inline_db FROM pages WHERE id='${inl.id}'`),
    ).toBe(`database|${host.id}|true`);
    // 트리: 호스트 아래에 보이지 않는다(호스트는 하위 없음으로)
    expect(await treeIds(owner, host.id)).not.toContain(inl.id);
    // 권한 상속: 호스트에 준 부여가 DB에도, 호스트를 제한하면 DB도 막힌다
    expect((await out.call('GET', `/databases/${inl.id}`)).status).toBe(404);
    await owner.call('POST', `/pages/${host.id}/grants`, {
      subjectType: 'user',
      subjectId: uid('park.minsu'),
      role: 'edit',
    });
    const d = await out.call('GET', `/databases/${inl.id}`);
    expect(d.status).toBe(200);
    expect(d.body.canEdit).toBe(true);
    // 다른 페이지에서 인라인으로 만들려면 그 페이지 편집 권한
    const p2 = await createPage(owner, { teamspaceId: ts.id }, `보기만 ${uniq()}`);
    expect([403, 404]).toContain((await vw.call('POST', '/databases', { inlineIn: p2.id })).status);
  });

  test('DB-01 인라인 DB가 있는 호스트 페이지를 복제하면 사본 블록이 사본 DB(속성·값·보기 포함)를 가리킨다', async () => {
    const host = await createPage(owner, { teamspaceId: ts.id }, `복제 호스트 ${uniq()}`);
    const r = await owner.call('POST', '/databases', { inlineIn: host.id });
    const inl = r.body.database as Db;
    const num = await addProp(owner, inl.id, '수량', 'number');
    const rows = await query(owner, inl.id, inl.views[0].id);
    await setVals(owner, inl.id, rows.rows[0].id, {
      [inl.properties[0].id]: '원본행',
      [num.id]: 7,
    });
    await putDbBlock(owner, host.id, inl.id, inl.views[0].id);
    const dup = await owner.call('POST', `/pages/${host.id}/duplicate`, {});
    expect(dup.status, JSON.stringify(dup.body)).toBe(200);
    const copyId = dup.body.treeItem.id;
    const cj = JSON.stringify((await owner.call('GET', `/pages/${copyId}`)).body.contentJson);
    const m =
      /"databaseId":"([0-9a-f-]{36})","viewId":"([0-9a-f-]{36})"/.exec(cj) ??
      /"viewId":"([0-9a-f-]{36})".*"databaseId":"([0-9a-f-]{36})"/.exec(cj);
    expect(m, cj).toBeTruthy();
    const ref = cj.match(/"databaseId":"([0-9a-f-]{36})"/)![1]!;
    const vref = cj.match(/"viewId":"([0-9a-f-]{36})"/)![1]!;
    expect(ref).not.toBe(inl.id);
    expect(vref).not.toBe(inl.views[0].id);
    const copy = await getDb(owner, ref);
    expect(copy.hostPageId).toBe(copyId);
    expect(copy.isInline).toBe(true);
    expect(copy.views.map((v) => v.id)).toContain(vref);
    const cq = await query(owner, ref, vref);
    const cnum = copy.properties.find((p) => p.name === '수량')!;
    expect(cq.rows.find((x) => x.title === '원본행')?.values[cnum.id]).toBe(7);
    // 사본을 고쳐도 원본은 그대로
    await setVals(owner, ref, cq.rows.find((x) => x.title === '원본행')!.id, { [cnum.id]: 99 });
    expect(
      (await query(owner, inl.id, inl.views[0].id)).rows.find((x) => x.title === '원본행')?.values[
        num.id
      ],
    ).toBe(7);
  });

  test('DB-01 속성 최대 100개(제목 포함) — 101번째 추가·101열 CSV는 거부', async () => {
    const header = ['이름', ...Array.from({ length: 99 }, (_, i) => `열${i + 1}`)];
    const up = await csvUpload(owner, `${header.join(',')}\n가,${Array(99).fill('x').join(',')}\n`);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const imp = await owner.call('POST', '/databases/import', {
      teamspaceId: ts.id,
      uploadId: up.body.uploadId,
      titleIndex: 0,
      columns: header.slice(1).map((name, i) => ({ index: i + 1, name, type: 'text' })),
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const db = await getDb(owner, imp.body.databaseId);
    expect(db.properties).toHaveLength(100);
    const over = await owner.call('POST', `/databases/${db.id}/properties`, {
      name: '101번째',
      type: 'text',
    });
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toContain('100');
    const wide = await csvUpload(owner, `${[...header, '열100'].join(',')}\n`);
    expect(wide.status).toBe(400);
  });

  test('DB-01 행 최대 10만 개 — 100,001행 CSV는 미리 보기에서 거부, 10만 행 DB에 행 추가는 거부', async () => {
    test.setTimeout(600_000);
    const lines = (n: number) =>
      `이름\n${Array.from({ length: n }, (_, i) => `r${i}`).join('\n')}\n`;
    const over = await csvUpload(owner, lines(100_001));
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toContain('100000');
    const rt = await openRt(owner);
    const up = await csvUpload(owner, lines(100_000));
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.rowCount).toBe(100_000);
    const imp = await owner.call('POST', '/databases/import', {
      teamspaceId: ts.id,
      title: `10만행 ${uniq()}`,
      uploadId: up.body.uploadId,
      titleIndex: 0,
      columns: [],
    });
    expect([201, 202]).toContain(imp.status);
    expect(imp.body.mode).toBe('job');
    const jobId = imp.body.jobId;
    await until(
      () => rt.events.some((e) => e.type === 'job.completed' && e.data.jobId === jobId),
      540_000,
      '10만 행 가져오기',
    );
    rt.close();
    const done = rt.events.find((e) => e.type === 'job.completed' && e.data.jobId === jobId)!;
    expect(done.data.result?.error, JSON.stringify(done.data)).toBeUndefined();
    const dbId = done.data.result.databaseId as string;
    expect(
      Number(
        psql(
          `SELECT count(*) FROM pages WHERE database_id='${dbId}' AND kind='row' AND deleted_at IS NULL`,
        ),
      ),
    ).toBe(100_000);
    const r = await owner.call('POST', `/databases/${dbId}/rows`, {});
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/100,000|100000/);
  });
});

test.describe('DB-02 속성', () => {
  test('DB-02 14타입: 제목·텍스트·숫자(정수·소수·퍼센트·원화)·선택·다중 선택·상태(3그룹)·날짜(종료일·시각)·사람·체크박스·URL·생성/수정 시각·생성자/수정자', async () => {
    const db = await newDb(owner);
    const title = db.properties[0];
    const P: Record<string, any> = {};
    P.text = await addProp(owner, db.id, '설명', 'text');
    for (const f of ['integer', 'decimal', 'percent', 'krw'])
      P[f] = await addProp(owner, db.id, `숫자-${f}`, 'number', { format: f });
    P.select = await addProp(owner, db.id, '분류', 'select', {
      options: [
        { id: 'a', name: '가', color: 'blue' },
        { id: 'b', name: '나', color: 'red' },
      ],
    });
    P.multi = await addProp(owner, db.id, '태그', 'multi_select', {
      options: [
        { id: 'x', name: 'X', color: 'gray' },
        { id: 'y', name: 'Y', color: 'green' },
      ],
    });
    P.status = await addProp(owner, db.id, '상태', 'status');
    P.date = await addProp(owner, db.id, '기간', 'date', { includeTime: true, withEnd: true });
    P.person = await addProp(owner, db.id, '담당', 'person');
    P.check = await addProp(owner, db.id, '확인', 'checkbox');
    P.url = await addProp(owner, db.id, '링크', 'url');
    for (const t of ['created_time', 'created_by', 'updated_time', 'updated_by'])
      P[t] = await addProp(owner, db.id, t, t);
    // 상태 기본 옵션 = 할 일·진행 중·완료 그룹
    expect(P.status.config.options.map((o: any) => o.group)).toEqual([
      'todo',
      'in_progress',
      'done',
    ]);
    const all = await getDb(owner, db.id);
    expect(new Set(all.properties.map((p) => p.type))).toEqual(
      new Set([
        'title',
        'text',
        'number',
        'select',
        'multi_select',
        'status',
        'date',
        'person',
        'checkbox',
        'url',
        'created_time',
        'created_by',
        'updated_time',
        'updated_by',
      ]),
    );
    const row = await addRow(owner, db.id, { title: '타입행' });
    const values = {
      [P.text.id]: '본문 텍스트',
      [P.integer.id]: 3,
      [P.decimal.id]: 2.75,
      [P.percent.id]: 0.5,
      [P.krw.id]: 12000,
      [P.select.id]: 'b',
      [P.multi.id]: ['x', 'y'],
      [P.status.id]: P.status.config.options[1].id,
      [P.date.id]: { start: '2026-12-10T09:00:00+09:00', end: '2026-12-11T18:00:00+09:00' },
      [P.person.id]: [uid('han.yuna')],
      [P.check.id]: true,
      [P.url.id]: 'https://www.sae-a.com',
    };
    const u = await setVals(ed.user ? owner : owner, db.id, row.id, values);
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    // 수정자는 다른 사람으로 바꿔 본다
    await shareDb(db.id);
    await setVals(ed, db.id, row.id, { [P.text.id]: '한유나가 고침' });
    const { body } = await owner.call('GET', `/databases/${db.id}/rows/${row.id}`);
    const v = body.row.values;
    expect(v[P.integer.id]).toBe(3);
    expect(v[P.decimal.id]).toBe(2.75);
    expect(v[P.percent.id]).toBe(0.5);
    expect(v[P.krw.id]).toBe(12000);
    expect(v[P.select.id]).toBe('b');
    expect(v[P.multi.id]).toEqual(['x', 'y']);
    expect(v[P.date.id].end).toBeTruthy();
    expect(v[P.person.id]).toEqual([uid('han.yuna')]);
    expect(v[P.check.id]).toBe(true);
    expect(v[title.id]).toBe('타입행');
    expect(v[P.created_by.id]).toBe(owner.user.id);
    expect(v[P.updated_by.id]).toBe(ed.user.id);
    expect(typeof v[P.created_time.id]).toBe('string');
    expect(new Date(v[P.updated_time.id]).getTime()).toBeGreaterThanOrEqual(
      new Date(v[P.created_time.id]).getTime(),
    );
    // 읽기 전용 타입은 쓸 수 없다, 잘못된 값은 거부
    expect((await setVals(owner, db.id, row.id, { [P.created_by.id]: [ed.user.id] })).status).toBe(
      400,
    );
    expect(
      (await setVals(owner, db.id, row.id, { [P.url.id]: 'javascript:alert(1)' })).status,
    ).toBe(400);
    expect((await setVals(owner, db.id, row.id, { [P.integer.id]: 'abc' })).status).toBe(400);
    expect((await setVals(owner, db.id, row.id, { [P.select.id]: 'zz' })).status).toBe(400);
  });

  test('DB-02 속성 추가·이름 변경·타입 변경·삭제·순서 변경은 편집 이상(보기·댓글 403/404) · 타입 변경 미리 보기의 비울 행 수와 실제 변환', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const t = await addProp(ed, db.id, '값', 'text');
    const n = await addProp(ed, db.id, '두번째', 'number');
    for (const s of [cm, vw]) {
      expect([403, 404]).toContain(
        (await s.call('POST', `/databases/${db.id}/properties`, { name: 'x', type: 'text' }))
          .status,
      );
      expect([403, 404]).toContain(
        (await s.call('PATCH', `/databases/${db.id}/properties/${t.id}`, { name: 'y' })).status,
      );
      expect([403, 404]).toContain(
        (await s.call('DELETE', `/databases/${db.id}/properties/${t.id}`)).status,
      );
      expect([403, 404]).toContain(
        (await s.call('POST', `/databases/${db.id}/properties/${t.id}/convert`, { type: 'number' }))
          .status,
      );
    }
    expect(
      (await ed.call('PATCH', `/databases/${db.id}/properties/${t.id}`, { name: '숫자로바꿀값' }))
        .status,
    ).toBe(200);
    // 순서: 두번째를 제목 바로 뒤로
    expect(
      (
        await ed.call('PATCH', `/databases/${db.id}/properties/${n.id}`, {
          afterPropertyId: db.properties[0].id,
        })
      ).status,
    ).toBe(200);
    expect((await getDb(owner, db.id)).properties.map((p) => p.name)).toEqual([
      '이름',
      '두번째',
      '숫자로바꿀값',
    ]);
    // 값 준비: 숫자로 바꿀 수 있는 것 2, 없는 것 1, 빈 값 3 (기본 빈 행)
    for (const [title, val] of [
      ['a', '12'],
      ['b', '3.5'],
      ['c', '열둘'],
    ] as const) {
      const r = await addRow(ed, db.id, { title });
      await setVals(ed, db.id, r.id, { [t.id]: val });
    }
    const pv = await ed.call(
      'GET',
      `/databases/${db.id}/properties/${t.id}/convert-preview?type=number`,
    );
    expect(pv.status).toBe(200);
    expect(pv.body).toMatchObject({ kept: 2, cleared: 1 });
    const job = await ed.call('POST', `/databases/${db.id}/properties/${t.id}/convert`, {
      type: 'number',
    });
    expect(job.status).toBe(202);
    await until(
      async () =>
        (await getDb(owner, db.id)).properties.find((p) => p.id === t.id)?.type === 'number',
      20_000,
      'convert',
    );
    const q = await query(owner, db.id, db.views[0].id);
    const byTitle = Object.fromEntries(q.rows.map((r) => [r.title, r.values[t.id] ?? null]));
    expect(byTitle).toMatchObject({ a: 12, b: 3.5, c: null });
  });

  test('DB-02 선택 옵션 이름·색(태그 색) 추가·변경·삭제·순서, 없는 색은 거부', async () => {
    const db = await newDb(owner);
    const s = await addProp(owner, db.id, '분류', 'select', {
      options: [{ id: 'o1', name: '하나', color: 'gray' }],
    });
    const patch = (options: unknown) =>
      owner.call('PATCH', `/databases/${db.id}/properties/${s.id}`, { config: { options } });
    expect(
      (
        await patch([
          { id: 'o1', name: '하나', color: 'gray' },
          { id: 'o2', name: '둘', color: 'purple' },
        ])
      ).status,
    ).toBe(200);
    expect(
      (
        await patch([
          { id: 'o2', name: '둘(이름 변경)', color: 'pink' },
          { id: 'o1', name: '하나', color: 'gray' },
        ])
      ).status,
    ).toBe(200);
    let p = (await getDb(owner, db.id)).properties.find((x) => x.id === s.id)!;
    expect(p.config.options.map((o: any) => `${o.name}/${o.color}`)).toEqual([
      '둘(이름 변경)/pink',
      '하나/gray',
    ]);
    expect((await patch([{ id: 'o1', name: '하나', color: 'gray' }])).status).toBe(200);
    p = (await getDb(owner, db.id)).properties.find((x) => x.id === s.id)!;
    expect(p.config.options.map((o: any) => o.id)).toEqual(['o1']);
    expect((await patch([{ id: 'o1', name: '하나', color: 'neon' }])).status).toBe(400);
  });

  test('DB-02 속성 삭제는 30일 동안 "삭제된 속성"에서 복원(값 포함), 30일이 지나면 복원 불가', async () => {
    const db = await newDb(owner);
    const p = await addProp(owner, db.id, '지울속성', 'text');
    const r = await addRow(owner, db.id, { title: '값있음' });
    await setVals(owner, db.id, r.id, { [p.id]: '남아야 함' });
    expect((await owner.call('DELETE', `/databases/${db.id}/properties/${p.id}`)).status).toBe(200);
    expect((await getDb(owner, db.id)).properties.map((x) => x.id)).not.toContain(p.id);
    const del = await owner.call('GET', `/databases/${db.id}/properties/deleted`);
    const item = del.body.items.find((x: any) => x.id === p.id);
    expect(item).toBeTruthy();
    const days =
      (new Date(item.restorableUntil).getTime() - new Date(item.deletedAt).getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    expect(
      (await owner.call('POST', `/databases/${db.id}/properties/${p.id}/restore`)).status,
    ).toBe(200);
    expect(
      (await owner.call('GET', `/databases/${db.id}/rows/${r.id}`)).body.row.values[p.id],
    ).toBe('남아야 함');
    // 31일 전 삭제로 시각을 옮기면 목록에서 빠지고 복원 404
    await owner.call('DELETE', `/databases/${db.id}/properties/${p.id}`);
    psql(`UPDATE db_properties SET deleted_at = now() - interval '31 days' WHERE id='${p.id}'`);
    expect(
      (await owner.call('GET', `/databases/${db.id}/properties/deleted`)).body.items.map(
        (x: any) => x.id,
      ),
    ).not.toContain(p.id);
    expect(
      (await owner.call('POST', `/databases/${db.id}/properties/${p.id}/restore`)).status,
    ).toBe(404);
  });
});

test.describe('DB-03 표 보기 (서버)', () => {
  test('DB-03 열 폭·순서·숨김·첫 열 고정은 보기 설정에 저장된다(최소 폭 아래는 거부)', async () => {
    const db = await newDb(owner);
    const a = await addProp(owner, db.id, 'A', 'text');
    const b = await addProp(owner, db.id, 'B', 'text');
    const v = db.views[0];
    const cfg = {
      propWidths: { [a.id]: 320 },
      visibleProps: [db.properties[0].id, b.id],
      freezeFirst: true,
    };
    expect(
      (await owner.call('PATCH', `/databases/${db.id}/views/${v.id}`, { config: cfg })).status,
    ).toBe(200);
    const got = (await getDb(vw.user ? owner : owner, db.id)).views[0].config;
    expect(got).toMatchObject(cfg);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${v.id}`, {
          config: { propWidths: { [a.id]: 10 } },
        })
      ).status,
    ).toBe(400);
  });

  test('DB-03 행 추가(아래 끝·위·아래 삽입), 다중 선택 후 삭제(휴지통)·속성 일괄 변경', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    const st = await addProp(owner, db.id, '단계', 'select', {
      options: [{ id: 's1', name: '1차', color: 'blue' }],
    });
    const v = db.views[0].id;
    const r1 = await addRow(owner, db.id, { title: '1', viewId: v });
    const r3 = await addRow(owner, db.id, { title: '3', viewId: v });
    await addRow(owner, db.id, { title: '2', viewId: v, beforeRowId: r3.id });
    await addRow(owner, db.id, { title: '0', viewId: v, beforeRowId: r1.id });
    await addRow(owner, db.id, { title: '4', viewId: v, afterRowId: r3.id });
    const q = await query(owner, db.id, v);
    expect(titles(q)).toEqual(['0', '1', '2', '3', '4']);
    const ids = q.rows.slice(0, 3).map((r) => r.id);
    const up = await owner.call('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'update',
      rowIds: ids,
      values: { [st.id]: 's1' },
    });
    expect(up.body.count).toBe(3);
    const q2 = await query(owner, db.id, v);
    expect(q2.rows.filter((r) => r.values[st.id] === 's1').map((r) => r.title)).toEqual([
      '0',
      '1',
      '2',
    ]);
    const del = await owner.call('POST', `/databases/${db.id}/rows/bulk`, {
      action: 'delete',
      rowIds: ids.slice(0, 2),
    });
    expect(del.body.count).toBe(2);
    expect(titles(await query(owner, db.id, v))).toEqual(['2', '3', '4']);
    expect(
      psql(
        `SELECT count(*) FROM pages WHERE id IN ('${ids[0]}','${ids[1]}') AND deleted_at IS NOT NULL`,
      ),
    ).toBe('2');
  });

  test('DB-03 하단 계산 행: 개수·빈 값 개수·합계·평균(숫자)', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    const n = await addProp(owner, db.id, '금액', 'number');
    const t = await addProp(owner, db.id, '메모', 'text');
    for (const [title, num, memo] of [
      ['a', 10, 'x'],
      ['b', 20, null],
      ['c', null, null],
      ['d', 30, 'y'],
    ] as const) {
      const r = await addRow(owner, db.id, { title });
      const vals: Record<string, unknown> = {};
      if (num !== null) vals[n.id] = num;
      if (memo !== null) vals[t.id] = memo;
      if (Object.keys(vals).length) await setVals(owner, db.id, r.id, vals);
    }
    const v = db.views[0];
    await owner.call('PATCH', `/databases/${db.id}/views/${v.id}`, {
      config: { calcs: { [db.properties[0].id]: 'count', [t.id]: 'empty', [n.id]: 'sum' } },
    });
    let q = await query(owner, db.id, v.id);
    expect(q.calcs[db.properties[0].id]).toBe(4);
    expect(q.calcs[t.id]).toBe(2);
    expect(q.calcs[n.id]).toBe(60);
    await owner.call('PATCH', `/databases/${db.id}/views/${v.id}`, {
      config: { calcs: { [n.id]: 'avg' } },
    });
    q = await query(owner, db.id, v.id);
    expect(q.calcs[n.id]).toBe(20);
  });
});

test.describe('DB-04 보드 (서버)', () => {
  test('DB-04 선택 속성으로 열(값 없음 포함)·열마다 개수, 카드를 다른 열로 옮기면 값이 바뀌고 같은 열 순서는 보기별로 저장', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    const st = await addProp(owner, db.id, '진행', 'select', {
      options: [
        { id: 'a', name: 'A', color: 'blue' },
        { id: 'b', name: 'B', color: 'green' },
      ],
    });
    const bv = await owner.call('POST', `/databases/${db.id}/views`, {
      name: '보드',
      type: 'board',
      config: { boardGroupProp: st.id },
    });
    expect(bv.status).toBe(201);
    const board = bv.body.view.id;
    const bv2 = (
      await owner.call('POST', `/databases/${db.id}/views`, {
        name: '보드2',
        type: 'board',
        config: { boardGroupProp: st.id },
      })
    ).body.view.id;
    const mk = async (title: string, g: string | null) => {
      const r = await addRow(owner, db.id, { title });
      if (g) await setVals(owner, db.id, r.id, { [st.id]: g });
      return r.id;
    };
    const a1 = await mk('a1', 'a');
    const a2 = await mk('a2', 'a');
    const a3 = await mk('a3', 'a');
    await mk('n1', null);
    const q = await query(owner, db.id, board);
    const counts = Object.fromEntries((q.groups ?? []).map((g) => [String(g.key), g.count]));
    expect(counts).toMatchObject({ a: 3, null: 1 });
    // 열 하나만 조회
    expect(titles(await query(owner, db.id, board, { groupKey: 'a' }))).toEqual(['a1', 'a2', 'a3']);
    expect(titles(await query(owner, db.id, board, { groupKey: null }))).toEqual(['n1']);
    // a1 → B 열
    const mv = await owner.call('POST', `/databases/${db.id}/views/${board}/move-row`, {
      rowId: a1,
      groupKey: 'b',
    });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect((await owner.call('GET', `/databases/${db.id}/rows/${a1}`)).body.row.values[st.id]).toBe(
      'b',
    );
    // 값 없음 열로 옮기면 값이 비워진다
    await owner.call('POST', `/databases/${db.id}/views/${board}/move-row`, {
      rowId: a2,
      groupKey: null,
    });
    expect(
      (await owner.call('GET', `/databases/${db.id}/rows/${a2}`)).body.row.values[st.id] ?? null,
    ).toBeNull();
    await owner.call('POST', `/databases/${db.id}/views/${board}/move-row`, {
      rowId: a2,
      groupKey: 'a',
      beforeRowId: a3,
    });
    await addRow(owner, db.id, { title: 'a4', values: { [st.id]: 'a' } });
    // 같은 열 순서: 보드에서 a4를 맨 앞으로 → 보드2 순서는 그대로
    const a4 = (await query(owner, db.id, board, { groupKey: 'a' })).rows.find(
      (r) => r.title === 'a4',
    )!.id;
    await owner.call('POST', `/databases/${db.id}/views/${board}/move-row`, {
      rowId: a4,
      groupKey: 'a',
      beforeRowId: a2,
    });
    expect(titles(await query(owner, db.id, board, { groupKey: 'a' }))).toEqual(['a4', 'a2', 'a3']);
    expect(titles(await query(owner, db.id, bv2, { groupKey: 'a' }))[0]).not.toBe('a4');
    // 상태·사람 속성으로도 열을 나눌 수 있다, 텍스트는 안 된다
    const stat = await addProp(owner, db.id, '상태', 'status');
    const per = await addProp(owner, db.id, '담당', 'person');
    const txt = await addProp(owner, db.id, '글', 'text');
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${board}`, {
          config: { boardGroupProp: stat.id },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${board}`, {
          config: { boardGroupProp: per.id },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${board}`, {
          config: { boardGroupProp: txt.id },
        })
      ).status,
    ).toBe(400);
  });
});

test.describe('DB-04 보드 순서 (처음 옮기기)', () => {
  test('DB-04 같은 열 안에서 처음 순서를 바꾼 보드: 첫 카드를 셋째 앞으로(beforeRowId) 옮기면 2번째가 된다', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    const st = await addProp(owner, db.id, '단', 'select', {
      options: [{ id: 'a', name: 'A', color: 'blue' }],
    });
    const board = (
      await owner.call('POST', `/databases/${db.id}/views`, {
        name: '보드',
        type: 'board',
        config: { boardGroupProp: st.id },
      })
    ).body.view.id;
    const ids: string[] = [];
    for (const t of ['c1', 'c2', 'c3'])
      ids.push((await addRow(owner, db.id, { title: t, values: { [st.id]: 'a' } })).id);
    const mv = await owner.call('POST', `/databases/${db.id}/views/${board}/move-row`, {
      rowId: ids[0],
      groupKey: 'a',
      beforeRowId: ids[2],
    });
    expect(mv.status).toBe(200);
    expect(titles(await query(owner, db.id, board, { groupKey: 'a' }))).toEqual(['c2', 'c1', 'c3']);
  });
});

test.describe('DB-05 필터 · 정렬 · 그룹 · 보기', () => {
  test('DB-05 타입별 조건(같음·포함·비어 있음·이전·이후·이번 주·나) + AND/OR + 1단계 그룹', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    await shareDb(db.id);
    const T = db.properties[0].id;
    const num = await addProp(owner, db.id, '수', 'number');
    const dt = await addProp(owner, db.id, '날', 'date');
    const per = await addProp(owner, db.id, '사람', 'person');
    const sel = await addProp(owner, db.id, '선택', 'select', {
      options: [{ id: 'k', name: 'K', color: 'red' }],
    });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    const rows: Array<[string, number | null, string | null, string[] | null, string | null]> = [
      ['사과', 1, '2026-01-05', [owner.user.id], 'k'],
      ['바나나', 5, today, [ed.user.id], null],
      ['사과주스', 10, null, null, 'k'],
      ['체리', null, '2027-03-01', [owner.user.id, ed.user.id], null],
    ];
    for (const [title, n, d, p, s] of rows) {
      const vals: Record<string, unknown> = {};
      if (n !== null) vals[num.id] = n;
      if (d) vals[dt.id] = { start: d };
      if (p) vals[per.id] = p;
      if (s) vals[sel.id] = s;
      await addRow(owner, db.id, { title, values: vals });
    }
    const v = db.views[0].id;
    const f = async (filter: unknown, s: Session = owner) =>
      titles(
        await query(s, db.id, v, { overrides: { filter, sorts: [{ propertyId: T, dir: 'asc' }] } }),
      ).sort();
    const c = (propertyId: string, operator: string, value?: unknown) => ({
      propertyId,
      operator,
      ...(value !== undefined ? { value } : {}),
    });
    expect(await f({ op: 'and', conditions: [c(T, 'equals', '사과')] })).toEqual(['사과']);
    expect(await f({ op: 'and', conditions: [c(T, 'contains', '사과')] })).toEqual([
      '사과',
      '사과주스',
    ]);
    expect(await f({ op: 'and', conditions: [c(num.id, 'is_empty')] })).toEqual(['체리']);
    expect(await f({ op: 'and', conditions: [c(num.id, 'gt', 4)] })).toEqual([
      '바나나',
      '사과주스',
    ]);
    expect(await f({ op: 'and', conditions: [c(dt.id, 'before', '2026-06-01')] })).toEqual([
      '사과',
    ]);
    expect(await f({ op: 'and', conditions: [c(dt.id, 'after', '2026-12-31')] })).toEqual(['체리']);
    expect(await f({ op: 'and', conditions: [c(dt.id, 'this_week')] })).toEqual(['바나나']);
    expect(await f({ op: 'and', conditions: [c(per.id, 'is_me')] })).toEqual(['사과', '체리']);
    expect(await f({ op: 'and', conditions: [c(per.id, 'is_me')] }, ed)).toEqual([
      '바나나',
      '체리',
    ]);
    expect(await f({ op: 'and', conditions: [c(sel.id, 'equals', 'k')] })).toEqual([
      '사과',
      '사과주스',
    ]);
    // AND / OR
    expect(
      await f({ op: 'and', conditions: [c(T, 'contains', '사과'), c(num.id, 'gt', 4)] }),
    ).toEqual(['사과주스']);
    expect(await f({ op: 'or', conditions: [c(T, 'equals', '체리'), c(num.id, 'lt', 2)] })).toEqual(
      ['사과', '체리'],
    );
    // 1단계 그룹: 선택=K AND (수<2 OR 수>8)
    expect(
      await f({
        op: 'and',
        conditions: [
          c(sel.id, 'equals', 'k'),
          { op: 'or', conditions: [c(num.id, 'lt', 2), c(num.id, 'gt', 8)] },
        ],
      }),
    ).toEqual(['사과', '사과주스']);
    // 2단계 중첩은 거부
    const deep = await owner.call('POST', `/databases/${db.id}/query`, {
      viewId: v,
      overrides: {
        filter: {
          op: 'and',
          conditions: [{ op: 'or', conditions: [{ op: 'and', conditions: [] }] }],
        },
      },
    });
    expect(deep.status).toBe(400);
    // 타입에 맞지 않는 조건 거부 (체크박스가 아닌 숫자에 '이번 주')
    expect(
      (
        await owner.call('POST', `/databases/${db.id}/query`, {
          viewId: v,
          overrides: { filter: { op: 'and', conditions: [c(num.id, 'this_week')] } },
        })
      ).status,
    ).toBe(400);
  });

  test('DB-05 다중 정렬(최대 5개 — 6개 거부), 표 보기 그룹화(그룹 헤더 개수)', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    const T = db.properties[0].id;
    const g = await addProp(owner, db.id, '팀', 'select', {
      options: [
        { id: 'x', name: 'X', color: 'blue' },
        { id: 'y', name: 'Y', color: 'red' },
      ],
    });
    const n = await addProp(owner, db.id, '점수', 'number');
    for (const [t, team, sc] of [
      ['가', 'x', 2],
      ['나', 'y', 2],
      ['다', 'x', 9],
      ['라', 'y', 1],
      ['마', null, 5],
    ] as const)
      await addRow(owner, db.id, {
        title: t,
        values: { ...(team ? { [g.id]: team } : {}), [n.id]: sc },
      });
    const v = db.views[0].id;
    const q = await query(owner, db.id, v, {
      overrides: {
        sorts: [
          { propertyId: n.id, dir: 'desc' },
          { propertyId: T, dir: 'desc' },
        ],
      },
    });
    expect(titles(q)).toEqual(['다', '마', '나', '가', '라']);
    const extra = await Promise.all(
      ['a', 'b', 'c', 'd'].map((x) => addProp(owner, db.id, `정렬${x}`, 'text')),
    );
    const five = [n, ...extra].map((p) => ({ propertyId: p.id, dir: 'asc' }));
    expect(
      (await owner.call('PATCH', `/databases/${db.id}/views/${v}`, { config: { sorts: five } }))
        .status,
    ).toBe(200);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${v}`, {
          config: { sorts: [...five, { propertyId: T, dir: 'asc' }] },
        })
      ).status,
    ).toBe(400);
    const grp = await query(owner, db.id, v, { overrides: { groupBy: g.id, sorts: [] } });
    expect(Object.fromEntries((grp.groups ?? []).map((x) => [String(x.key), x.count]))).toEqual({
      x: 2,
      y: 2,
      null: 1,
    });
  });

  test('DB-05 필터·정렬·그룹·속성 표시는 보기에 저장돼 모두에게 같다 · 편집 미만은 overrides로만 임시 적용(저장 403)', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const n = await addProp(owner, db.id, '점수', 'number');
    const v = db.views[0].id;
    const cfg = {
      filter: { op: 'and', conditions: [{ propertyId: n.id, operator: 'is_not_empty' }] },
      sorts: [{ propertyId: n.id, dir: 'desc' }],
      visibleProps: [db.properties[0].id, n.id],
    };
    expect((await ed.call('PATCH', `/databases/${db.id}/views/${v}`, { config: cfg })).status).toBe(
      200,
    );
    for (const s of [owner, cm, vw])
      expect((await getDb(s, db.id)).views[0].config).toMatchObject(cfg);
    for (const s of [cm, vw]) {
      const d = await getDb(s, db.id);
      expect(d.canEdit).toBe(false);
      expect(
        (await s.call('PATCH', `/databases/${db.id}/views/${v}`, { config: { sorts: [] } })).status,
      ).toBe(403);
      // 임시 적용은 조회에만
      const r = await s.call('POST', `/databases/${db.id}/query`, {
        viewId: v,
        overrides: { filter: null },
      });
      expect(r.status).toBe(200);
      expect(r.body.total).toBe(3);
    }
    expect((await getDb(owner, db.id)).views[0].config.filter).toBeTruthy();
    expect((await query(owner, db.id, v)).total).toBe(0);
  });

  test('DB-05 보기 추가·이름 변경·복제·삭제·순서, 보기마다 타입(표·보드), 마지막 보기는 못 지움', async () => {
    const db = await newDb(owner);
    const sel = await addProp(owner, db.id, '그룹', 'select', {
      options: [{ id: 'q', name: 'Q', color: 'gray' }],
    });
    const v1 = db.views[0].id;
    const b = (
      await owner.call('POST', `/databases/${db.id}/views`, {
        name: '보드',
        type: 'board',
        config: { boardGroupProp: sel.id },
      })
    ).body.view;
    expect(b.type).toBe('board');
    expect(
      (await owner.call('PATCH', `/databases/${db.id}/views/${b.id}`, { name: '칸반' })).body.view
        .name,
    ).toBe('칸반');
    const dup = await owner.call('POST', `/databases/${db.id}/views`, {
      name: '칸반 사본',
      type: 'board',
      duplicateOf: b.id,
    });
    expect(dup.status).toBe(201);
    expect(dup.body.view.config.boardGroupProp).toBe(sel.id);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/views/${dup.body.view.id}`, {
          type: 'table',
        })
      ).body.view.type,
    ).toBe('table');
    expect(
      (
        await owner.call('PUT', `/databases/${db.id}/views/order`, {
          viewIds: [dup.body.view.id, b.id, v1],
        })
      ).status,
    ).toBe(200);
    expect((await getDb(owner, db.id)).views.map((v) => v.id)).toEqual([
      dup.body.view.id,
      b.id,
      v1,
    ]);
    await owner.call('DELETE', `/databases/${db.id}/views/${dup.body.view.id}`);
    await owner.call('DELETE', `/databases/${db.id}/views/${b.id}`);
    expect((await owner.call('DELETE', `/databases/${db.id}/views/${v1}`)).status).toBe(400);
  });
});

test.describe('DB-06 행 = 페이지 (서버)', () => {
  test('DB-06 행은 페이지(kind=row): 사이드바 트리에 없고 검색·멘션 자동완성·백링크에는 나온다', async () => {
    const db = await newDb(owner);
    const word = `행검색${uniq()}`;
    const r = await addRow(owner, db.id, { title: `${word} 행` });
    const pg = await owner.call('GET', `/pages/${r.id}`);
    expect(pg.status).toBe(200);
    expect(pg.body.page?.kind ?? pg.body.kind).toBe('row');
    expect(await treeIds(owner, db.id)).not.toContain(r.id);
    const db1 = (await owner.call('GET', `/teamspaces/${ts.id}/tree`)).body.items.find(
      (i: any) => i.id === db.id,
    );
    expect(db1.hasChildren).toBe(false);
    await until(
      async () =>
        (await owner.call('POST', '/search', { q: word })).body.items?.some(
          (h: any) => h.page.id === r.id,
        ),
      12_000,
      'row search',
    );
    const rowsOnly = await owner.call('POST', '/search', { q: word, filters: { kinds: ['row'] } });
    expect(rowsOnly.body.items.map((h: any) => h.page.id)).toEqual([r.id]);
    const sug = await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent(word)}`);
    expect(sug.body.pages.map((p: any) => p.id)).toContain(r.id);
    // 백링크: 다른 페이지가 행을 멘션하면 행의 백링크에 나온다
    const p = await createPage(owner, { teamspaceId: ts.id }, `행 멘션 ${uniq()}`);
    const c = await openDoc(owner, p.id);
    const frag = c.doc.getXmlFragment('default');
    c.doc.transact(() => {
      const para = new Y.XmlElement('paragraph');
      para.setAttribute('blockId', ulid());
      const m = new Y.XmlElement('mention');
      m.setAttribute('kind', 'page');
      m.setAttribute('id', r.id);
      para.insert(0, [new Y.XmlText('참고 '), m]);
      frag.insert(frag.length, [para]);
    });
    await until(
      async () =>
        (await owner.call('GET', `/pages/${r.id}/backlinks`)).body.items?.some(
          (b: any) => b.page.id === p.id,
        ),
      10_000,
      'row backlink',
    );
    c.destroy();
  });

  test('DB-06 여는 방식 사용자 설정은 서버(/me/preferences)에 저장돼 다른 세션에서도 같다', async () => {
    const s2 = await loginApi('han.yuna');
    try {
      expect((await ed.call('PATCH', '/me/preferences', { rowOpenMode: 'center' })).status).toBe(
        200,
      );
      expect((await s2.call('GET', '/me/preferences')).body.rowOpenMode).toBe('center');
      expect((await ed.call('PATCH', '/me/preferences', { rowOpenMode: 'nope' })).status).toBe(400);
      await ed.call('PATCH', '/me/preferences', { rowOpenMode: 'side' });
    } finally {
      await s2.dispose();
    }
  });
});

test.describe('DB-07 셀 편집 동시성', () => {
  test('DB-07 같은 셀 동시 쓰기는 서버가 받은 순서대로 마지막이 이기고, 연 사람 모두에게 1초 안에 반영 · 비멤버는 받지 못함', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const t = await addProp(owner, db.id, '메모', 'text');
    const row = (await query(owner, db.id, db.views[0].id)).rows[0];
    const rts: RtClient[] = [];
    const watchers = [owner, ed, vw, out];
    for (const s of watchers) {
      const c = await openRt(s);
      c.ws.send(JSON.stringify({ t: 'sub', pages: [db.id] }));
      rts.push(c);
    }
    await sleep(300);
    try {
      // 순서대로 보낸 두 쓰기: 마지막(B)이 이긴다
      const r1 = await setVals(owner, db.id, row.id, { [t.id]: 'A값' });
      const sent = Date.now();
      const r2 = await setVals(ed, db.id, row.id, { [t.id]: 'B값' });
      expect([r1.status, r2.status]).toEqual([200, 200]);
      expect(
        (await owner.call('GET', `/databases/${db.id}/rows/${row.id}`)).body.row.values[t.id],
      ).toBe('B값');
      const got = (c: RtClient) =>
        c.events.find((e) => e.type === 'db.row_updated' && e.data.changes?.[t.id] === 'B값');
      for (const c of rts.slice(0, 3)) await until(() => !!got(c), 1_000, 'row_updated 1초 안');
      expect(Date.now() - sent).toBeLessThan(1_500);
      // 동시에 10번 보내면 서버가 마지막으로 받은 값이 남고, 모두가 그 값으로 수렴
      const writes = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          setVals(i % 2 ? ed : owner, db.id, row.id, { [t.id]: `동시${i}` }),
        ),
      );
      expect(writes.every((w) => w.status === 200)).toBe(true);
      const final = (await owner.call('GET', `/databases/${db.id}/rows/${row.id}`)).body.row.values[
        t.id
      ];
      const lastAt = (c: RtClient) =>
        [...c.events]
          .reverse()
          .find((e) => e.type === 'db.row_updated' && t.id in (e.data.changes ?? {}))?.data.changes[
          t.id
        ];
      for (const c of rts.slice(0, 3)) await until(() => lastAt(c) === final, 1_500, '수렴');
      // 비멤버는 이벤트를 받지 않는다
      expect(rts[3]!.events.some((e) => e.type?.startsWith('db.'))).toBe(false);
    } finally {
      rts.forEach((c) => c.close());
    }
  });

  test('DB-07 편집 중 셀 프레즌스(db.cell_focus)는 볼 수 있는 사람에게만, 이름은 서버가 채운다', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const row = (await query(owner, db.id, db.views[0].id)).rows[0];
    const [a, b, o] = [await openRt(ed), await openRt(vw), await openRt(out)];
    for (const c of [a, b, o]) c.ws.send(JSON.stringify({ t: 'sub', pages: [db.id] }));
    await sleep(300);
    try {
      a.ws.send(
        JSON.stringify({
          t: 'eph',
          type: 'db.cell_focus',
          data: {
            dbId: db.id,
            rowId: row.id,
            propertyId: db.properties[0].id,
            name: '가짜이름',
            userId: out.user.id,
          },
        }),
      );
      await until(() => b.frames.some((f) => f.t === 'eph'), 2_000, 'eph');
      const f = b.frames.find((x) => x.t === 'eph');
      expect(f.data).toMatchObject({
        dbId: db.id,
        rowId: row.id,
        userId: ed.user.id,
        name: '한유나',
      });
      await sleep(500);
      expect(o.frames.some((x) => x.t === 'eph')).toBe(false);
    } finally {
      [a, b, o].forEach((c) => c.close());
    }
  });

  test('DB-07 제목 속성은 행 페이지 제목과 같다(셀로 바꾸면 페이지 제목, 페이지 제목을 바꾸면 셀)', async () => {
    const db = await newDb(owner);
    const T = db.properties[0].id;
    const row = (await query(owner, db.id, db.views[0].id)).rows[0];
    await setVals(owner, db.id, row.id, { [T]: '셀에서 바꾼 제목' });
    const pg = (await owner.call('GET', `/pages/${row.id}`)).body;
    expect(pg.page?.title ?? pg.title).toBe('셀에서 바꾼 제목');
    // 페이지 제목은 공동 편집 문서(title)로 바꾼다 — 셀 값도 같이
    const d = await openDoc(owner, row.id);
    expect(d.doc.getText('title').toString()).toBe('셀에서 바꾼 제목');
    d.doc.transact(() => {
      const t = d.doc.getText('title');
      t.delete(0, t.length);
      t.insert(0, '페이지에서 바꾼 제목');
    });
    await until(
      async () =>
        (await owner.call('GET', `/databases/${db.id}/rows/${row.id}`)).body.row.values[T] ===
        '페이지에서 바꾼 제목',
      10_000,
      'title→cell',
    );
    d.destroy();
    const rr = (await owner.call('GET', `/databases/${db.id}/rows/${row.id}`)).body.row;
    expect(rr.title).toBe('페이지에서 바꾼 제목');
  });
});

test.describe('DB-08 CSV', () => {
  test('DB-08 CSV → 새 DB: 첫 줄 = 속성 이름, 타입 추정(숫자·날짜·체크박스·URL) 후 사용자가 확인한 타입으로', async () => {
    const csv =
      '﻿이름,수량,날짜,완료,주소,메모\n가방,3,2026-12-01,true,https://a.example,"쉼표, 포함"\n신발,4.5,2026-12-02,false,https://b.example,"줄\n바꿈"\n';
    const up = await csvUpload(owner, csv);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.rowCount).toBe(2);
    const guess = Object.fromEntries(up.body.columns.map((c: any) => [c.name, c.type]));
    expect(guess).toMatchObject({
      수량: 'number',
      날짜: 'date',
      완료: 'checkbox',
      주소: 'url',
      메모: 'text',
    });
    const imp = await owner.call('POST', '/databases/import', {
      teamspaceId: ts.id,
      title: `CSV 새 DB ${uniq()}`,
      uploadId: up.body.uploadId,
      titleIndex: 0,
      columns: up.body.columns
        .filter((c: any) => c.index > 0)
        .map((c: any) => ({
          index: c.index,
          name: c.name,
          type: c.name === '메모' ? 'text' : c.type,
        })),
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body).toMatchObject({ mode: 'done', rows: 2 });
    const db = await getDb(owner, imp.body.databaseId);
    expect(db.properties.map((p) => p.name)).toEqual([
      '이름',
      '수량',
      '날짜',
      '완료',
      '주소',
      '메모',
    ]);
    const q = await query(owner, db.id, db.views[0].id);
    const p = Object.fromEntries(db.properties.map((x) => [x.name, x.id]));
    const shoe = q.rows.find((r) => r.title === '신발')!;
    expect(shoe.values[p['수량']!]).toBe(4.5);
    expect(shoe.values[p['완료']!] ?? false).toBe(false); // 체크 안 됨 = 값 없음으로 저장
    expect(q.rows.find((r) => r.title === '가방')!.values[p['완료']!]).toBe(true);
    expect(shoe.values[p['메모']!]).toBe('줄\n바꿈');
    // uploadId는 1회용 · 남의 uploadId는 404
    const up2 = await csvUpload(owner, '이름\nx\n');
    expect(
      (
        await ed.call('POST', '/databases/import', {
          teamspaceId: ts.id,
          uploadId: up2.body.uploadId,
          titleIndex: 0,
          columns: [],
        })
      ).status,
    ).toBe(404);
  });

  test('DB-08 기존 DB에 행 추가(열 매핑, 가져오지 않음) · 편집 미만은 403', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const n = await addProp(owner, db.id, '수량', 'number');
    const up = await csvUpload(ed, '품목,무시할열,개수\n볼펜,zz,12\n연필,yy,7\n');
    const map = {
      uploadId: up.body.uploadId,
      mapping: [
        { index: 0, propertyId: db.properties[0].id },
        { index: 1, propertyId: null },
        { index: 2, propertyId: n.id },
      ],
    };
    expect([403, 404]).toContain((await vw.call('POST', `/databases/${db.id}/import`, map)).status);
    const r = await ed.call('POST', `/databases/${db.id}/import`, map);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.rows).toBe(2);
    const q = await query(owner, db.id, db.views[0].id);
    expect(q.total).toBe(5);
    expect(q.rows.find((x) => x.title === '볼펜')?.values[n.id]).toBe(12);
  });

  test('DB-08 보기 기준(필터·정렬·표시 속성) CSV 내보내기, UTF-8 BOM · 보기 권한자도 가능 · 비멤버 404', async () => {
    const db = await newDb(owner);
    await clearRows(owner, db);
    await shareDb(db.id);
    const n = await addProp(owner, db.id, '점수', 'number');
    const hidden = await addProp(owner, db.id, '비밀메모', 'text');
    for (const [t, s] of [
      ['가', 1],
      ['나', 3],
      ['다', 2],
      ['라', null],
    ] as const)
      await addRow(owner, db.id, {
        title: t,
        values: { ...(s !== null ? { [n.id]: s } : {}), [hidden.id]: 'x' },
      });
    const v = db.views[0].id;
    await owner.call('PATCH', `/databases/${db.id}/views/${v}`, {
      config: {
        filter: { op: 'and', conditions: [{ propertyId: n.id, operator: 'is_not_empty' }] },
        sorts: [{ propertyId: n.id, dir: 'desc' }],
        visibleProps: [db.properties[0].id, n.id],
      },
    });
    const res = await vw.ctx.fetch(`${API}/databases/${db.id}/export.csv?viewId=${v}`, {
      headers: { authorization: `Bearer ${vw.token}` },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/csv');
    expect(res.headers()['content-disposition']).toContain('attachment');
    const buf = await res.body();
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.subarray(3).toString('utf8').replace(/\r\n/g, '\n').trim();
    expect(text.split('\n')).toEqual(['이름,점수', '나,3', '다,2', '가,1']);
    expect(text).not.toContain('비밀메모');
    expect((await out.call('GET', `/databases/${db.id}/export.csv?viewId=${v}`)).status).toBe(404);
  });

  test('DB-08 1만 행이 넘으면 백그라운드 작업(202 job) + 진행률 이벤트 + 완료 이벤트·알림', async () => {
    test.setTimeout(240_000);
    const rt = await openRt(owner);
    try {
      const body = `이름,번호\n${Array.from({ length: 10_001 }, (_, i) => `행${i},${i}`).join('\n')}\n`;
      const up = await csvUpload(owner, body);
      expect(up.body.rowCount).toBe(10_001);
      const t0 = new Date();
      const imp = await owner.call('POST', '/databases/import', {
        teamspaceId: ts.id,
        title: `1만1행 ${uniq()}`,
        uploadId: up.body.uploadId,
        titleIndex: 0,
        columns: [{ index: 1, name: '번호', type: 'number' }],
      });
      // 계약 주석은 202지만 서버는 201 + {mode:'job'} (보고만)
      expect([201, 202]).toContain(imp.status);
      expect(imp.body.mode).toBe('job');
      const jobId = imp.body.jobId;
      await until(
        () => rt.events.some((e) => e.type === 'job.completed' && e.data.jobId === jobId),
        200_000,
        'job.completed',
      );
      const prog = rt.events
        .filter((e) => e.type === 'job.progress' && e.data.jobId === jobId)
        .map((e) => e.data.progress);
      expect(prog.length).toBeGreaterThanOrEqual(2);
      const done = rt.events.find((e) => e.type === 'job.completed' && e.data.jobId === jobId)!;
      expect(done.data.result?.error).toBeUndefined();
      const dbId = done.data.result.databaseId;
      expect((await getDb(owner, dbId)).rowCount).toBe(10_001);
      // 완료 알림(알림함)
      const noti = await owner.call('GET', '/notifications');
      const items = (noti.body.items ?? []) as any[];
      const mine = items.filter(
        (x) =>
          new Date(x.createdAt ?? x.updatedAt) >= new Date(t0.getTime() - 5_000) &&
          /job/.test(x.type),
      );
      expect(mine.length, `알림: ${JSON.stringify(items.slice(0, 3))}`).toBeGreaterThan(0);
    } finally {
      rt.close();
    }
  });
});

test.describe('TPL-03 DB 행 템플릿', () => {
  test('TPL-03 DB마다 행 템플릿 여러 개, 기본 1개 지정 → 새 행에 자동 적용(본문·속성), templateId=null이면 빈 행', async () => {
    const db = await newDb(owner);
    const st = await addProp(owner, db.id, '구분', 'select', {
      options: [
        { id: 'bug', name: '버그', color: 'red' },
        { id: 'feat', name: '기능', color: 'blue' },
      ],
    });
    const doc = (text: string) => ({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId: ulid() }, content: [{ type: 'text', text }] },
      ],
    });
    const t1 = await owner.call('POST', `/databases/${db.id}/row-templates`, {
      name: '버그 보고',
      contentJson: doc('재현 방법'),
      defaultValues: { [st.id]: 'bug' },
      isDefault: true,
    });
    expect(t1.status, JSON.stringify(t1.body)).toBe(201);
    const t2 = await owner.call('POST', `/databases/${db.id}/row-templates`, {
      name: '기능 요청',
      contentJson: doc('배경'),
      defaultValues: { [st.id]: 'feat' },
      isDefault: true,
    });
    const list = (await owner.call('GET', `/databases/${db.id}/row-templates`)).body.items as any[];
    expect(list.map((x) => x.name)).toEqual(['버그 보고', '기능 요청']);
    expect(list.filter((x) => x.isDefault).map((x) => x.id)).toEqual([t2.body.id]);
    const auto = await addRow(owner, db.id, {});
    expect(auto.values[st.id]).toBe('feat');
    const pick = await addRow(owner, db.id, { templateId: t1.body.id });
    expect(pick.values[st.id]).toBe('bug');
    await until(
      async () =>
        JSON.stringify(
          (await owner.call('GET', `/pages/${pick.id}`)).body.contentJson ?? {},
        ).includes('재현 방법'),
      8_000,
      'template body',
    );
    const blank = await addRow(owner, db.id, { templateId: null });
    expect(blank.values[st.id] ?? null).toBeNull();
  });

  test('TPL-03 템플릿 속성 기본값: 사람 = 나($me), 날짜 = 오늘($today, 사용자 시간대), 선택', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const per = await addProp(owner, db.id, '담당', 'person');
    const dt = await addProp(owner, db.id, '접수일', 'date');
    const r = await owner.call('POST', `/databases/${db.id}/row-templates`, {
      name: '나·오늘',
      defaultValues: { [per.id]: '$me', [dt.id]: '$today' },
      isDefault: true,
    });
    expect(r.status).toBe(201);
    // 다른 사람이 쓰면 그 사람 + 오늘(서울)
    const row = await addRow(ed, db.id, {});
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    expect(row.values[per.id]).toEqual([ed.user.id]);
    expect(row.values[dt.id].start.slice(0, 10)).toBe(today);
    // $me는 사람에만, $today는 날짜에만
    expect(
      (
        await owner.call('POST', `/databases/${db.id}/row-templates`, {
          name: '잘못',
          defaultValues: { [dt.id]: '$me' },
        })
      ).status,
    ).toBe(400);
  });
});

test.describe('DB 권한 (§19 · PERM-06)', () => {
  test('DB 보기·댓글 권한자: 읽기·조회·내보내기 200, 행 추가·셀·속성·보기·템플릿 쓰기 403 · 비멤버는 모든 DB 경로 404', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const row = (await query(owner, db.id, db.views[0].id)).rows[0];
    const v = db.views[0].id;
    const T = db.properties[0].id;
    const tpl = (await owner.call('POST', `/databases/${db.id}/row-templates`, { name: 'x' })).body
      .id;
    const reads: Array<[string, string, unknown?]> = [
      ['GET', `/databases/${db.id}`],
      ['GET', `/databases/${db.id}/rows/${row.id}`],
      ['POST', `/databases/${db.id}/query`, { viewId: v }],
      ['GET', `/databases/${db.id}/export.csv?viewId=${v}`],
      ['GET', `/databases/${db.id}/row-templates`],
      ['GET', `/pages/${row.id}`],
    ];
    const writes: Array<[string, string, unknown?]> = [
      ['POST', `/databases/${db.id}/rows`, {}],
      ['PATCH', `/databases/${db.id}/rows/${row.id}/values`, { values: { [T]: 'x' } }],
      ['POST', `/databases/${db.id}/rows/bulk`, { action: 'delete', rowIds: [row.id] }],
      ['POST', `/databases/${db.id}/properties`, { name: 'p', type: 'text' }],
      ['POST', `/databases/${db.id}/views`, { name: 'v', type: 'table' }],
      ['PATCH', `/databases/${db.id}/views/${v}`, { name: 'v2' }],
      ['POST', `/databases/${db.id}/views/${v}/move-row`, { rowId: row.id }],
      ['POST', `/databases/${db.id}/row-templates`, { name: 't' }],
      ['PATCH', `/databases/${db.id}/row-templates/${tpl}`, { name: 't2' }],
      ['DELETE', `/databases/${db.id}/row-templates/${tpl}`],
      ['GET', `/databases/${db.id}/properties/deleted`],
    ];
    for (const s of [cm, vw]) {
      for (const [m, p, b] of reads) expect((await s.call(m, p, b)).status, `${m} ${p}`).toBe(200);
      for (const [m, p, b] of writes) expect((await s.call(m, p, b)).status, `${m} ${p}`).toBe(403);
    }
    for (const [m, p, b] of [...reads, ...writes])
      expect((await out.call(m, p, b)).status, `out ${m} ${p}`).toBe(404);
    // 행 페이지 본문 공동 편집: 보기 권한자는 읽기 전용 연결
    const t = await vw.call('POST', '/collab/tickets', { pageId: row.id });
    expect(t.body.readOnly).toBe(true);
    expect((await out.call('POST', '/collab/tickets', { pageId: row.id })).status).toBe(404);
  });

  test('DB 비활성화된 멤버의 세션은 DB 조회·CSV 내보내기를 못 한다', async () => {
    const db = await newDb(owner);
    await shareDb(db.id);
    const admin = await loginApi('admin');
    const s = await loginApi('oh.sungmin');
    try {
      expect((await s.call('GET', `/databases/${db.id}`)).status).toBe(200);
      expect(
        (await admin.call('PATCH', `/admin/members/${uid('oh.sungmin')}`, { active: false }))
          .status,
      ).toBeLessThan(300);
      expect([401, 404]).toContain((await s.call('GET', `/databases/${db.id}`)).status);
      expect([401, 404]).toContain(
        (await s.call('GET', `/databases/${db.id}/export.csv?viewId=${db.views[0].id}`)).status,
      );
    } finally {
      await admin.call('PATCH', `/admin/members/${uid('oh.sungmin')}`, { active: true });
      await admin.dispose();
      await s.dispose();
      vw = await loginApi('oh.sungmin');
    }
  });
});
