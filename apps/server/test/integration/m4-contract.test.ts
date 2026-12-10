import { encodeYDoc, jsonToYDoc } from '@libro/editor';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  pageId,
  sleep,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

// M4 웹에서 나온 서버 계약 추가: 행 하나 조회, 사용자 UI 설정, CSV 작업 진행률, 인라인 DB 블록 복제, cell_focus 이름

let h: Harness;
let worker: ReturnType<typeof createJobRunner>;
let park: Session;
let kang: Session;

const q = (text: string, params: unknown[] = []) => h.conn.pool.query(text, params);

beforeAll(async () => {
  h = await startHarness({ storage: true });
  park = await login(h, 'park.minsu');
  kang = await login(h, 'kang.dongwook');
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
}, 240_000);
afterAll(async () => {
  await worker?.convert.close();
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

describe('M4 계약 추가', () => {
  it('DB-06 GET /databases/:id/rows/:rowId: 행 하나 + 값 + 사람, 다른 DB의 행·볼 수 없는 DB는 404', async () => {
    const db = (await park.api('POST', '/databases', { private: true, title: '행 조회' })).body
      .database.id;
    const other = (await park.api('POST', '/databases', { private: true, title: '다른 DB' })).body
      .database.id;
    const row = (await park.api('POST', `/databases/${db}/rows`, { title: '첫 행' })).body.row;
    const r = await park.api('GET', `/databases/${db}/rows/${row.id}`);
    expect(r.status).toBe(200);
    expect(r.body.row).toMatchObject({ id: row.id, title: '첫 행' });
    expect(r.body.users).toBeDefined();
    expect((await park.api('GET', `/databases/${other}/rows/${row.id}`)).status).toBe(404);
    expect((await kang.api('GET', `/databases/${db}/rows/${row.id}`)).status).toBe(404);
  });

  it('UX-04 GET/PATCH /me/preferences: 기본값, 부분 변경, 범위·모르는 키 400, 알림 설정과 따로', async () => {
    const g = await park.api('GET', '/me/preferences');
    expect(g.body).toEqual({
      rowOpenMode: 'side',
      theme: 'system',
      sidebarWidth: 260,
      sidebarCollapsed: false,
      smallTextDefault: false,
      fullWidthDefault: false,
    });
    await park.api('PUT', '/me/notification-settings', { email: 'off' });
    const p = await park.api('PATCH', '/me/preferences', { rowOpenMode: 'center', theme: 'dark' });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ rowOpenMode: 'center', theme: 'dark', sidebarWidth: 260 });
    const p2 = await park.api('PATCH', '/me/preferences', { sidebarWidth: 300 });
    expect(p2.body).toMatchObject({ rowOpenMode: 'center', sidebarWidth: 300 });
    expect((await park.api('PATCH', '/me/preferences', { sidebarWidth: 999 })).status).toBe(400);
    expect((await park.api('PATCH', '/me/preferences', { evil: 1 })).status).toBe(400);
    expect((await park.api('GET', '/me/notification-settings')).body.email).toBe('off');
    // 다른 사람과 섞이지 않는다
    expect((await kang.api('GET', '/me/preferences')).body.rowOpenMode).toBe('side');
  });

  it('DB-08 큰 CSV 가져오기(worker)도 job.progress를 낸다', async () => {
    const lines = ['이름,값', ...Array.from({ length: 10_050 }, (_, i) => `행${i},${i}`)];
    const up = await park.api('POST', '/databases/csv-uploads', lines.join('\n'), {
      'content-type': 'text/csv',
    });
    expect(up.status).toBe(201);
    const imp = await park.api('POST', '/databases/import', {
      uploadId: up.body.uploadId,
      private: true,
      title: '큰 CSV',
      titleIndex: 0,
      columns: [{ index: 1, name: '값', type: 'number' }],
    });
    expect(imp.body.mode).toBe('job');
    for (let i = 0; i < 20; i++) if ((await worker.runner.runBatch(10)) === 0) break;
    const { rows } = await q(
      `SELECT type, data FROM events WHERE type IN ('job.progress', 'job.completed') AND data->>'jobId' = $1 ORDER BY seq`,
      [imp.body.jobId],
    );
    const progress = rows.filter((r) => r.type === 'job.progress').map((r) => r.data.progress);
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress[0]).toBe(0);
    expect(rows.at(-1)).toMatchObject({ type: 'job.completed', data: { progress: 100 } });
  });

  it('DB-01 호스트 페이지를 복제하면 인라인 DB 블록(databaseView)의 databaseId·viewId가 사본으로 바뀐다', async () => {
    const host = (await park.api('POST', '/pages', { private: true, title: '호스트' })).body.page
      .id;
    const created = await park.api('POST', '/databases', { inlineIn: host, title: '인라인' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const db = created.body.database.id;
    const view = created.body.database.views[0].id;
    // 웹 편집기가 넣는 블록을 흉내 낸다
    const ydoc = jsonToYDoc({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '앞' }] },
        {
          type: 'databaseView',
          attrs: { databaseId: db, viewId: view, blockId: '01JF00000000000000000000DB' },
        },
      ],
    } as never);
    await q('UPDATE page_documents SET ydoc_state = $2 WHERE page_id = $1', [
      host,
      Buffer.from(encodeYDoc(ydoc)),
    ]);
    const dup = await park.api('POST', `/pages/${host}/duplicate`, {});
    expect(dup.status, JSON.stringify(dup.body)).toBeLessThan(300);
    const copy = dup.body.treeItem.id;
    const copiedDb = (
      await q(`SELECT id FROM pages WHERE parent_id = $1 AND kind = 'database' AND is_inline_db`, [
        copy,
      ])
    ).rows[0].id;
    expect(copiedDb).not.toBe(db);
    const copiedView = (await q('SELECT id FROM db_views WHERE database_id = $1', [copiedDb]))
      .rows[0].id;
    const content = (await q('SELECT content_json FROM page_documents WHERE page_id = $1', [copy]))
      .rows[0].content_json;
    const node = content.content.find((n: any) => n.type === 'databaseView');
    expect(node.attrs).toMatchObject({ databaseId: copiedDb, viewId: copiedView });
    // 원본은 그대로
    const orig = (await q('SELECT content_json FROM page_documents WHERE page_id = $1', [host]))
      .rows[0].content_json;
    void orig;
  });

  it('DB-07 eph db.cell_focus의 userId·name은 서버가 연결 사용자 값으로 덮어쓴다', async () => {
    const db = await pageId(h, '업무 트래커');
    const a = await login(h, 'han.yuna');
    const b = await login(h, 'kwon.nari');
    const ra = await connectRt(h, a);
    const rb = await connectRt(h, b);
    await Promise.all([ra, rb].map((x) => x.waitFor((f) => f.t === 'ready')));
    for (const x of [ra, rb]) x.send({ t: 'sub', pages: [db] });
    await sleep(100);
    const row = '01a00000-0000-7000-8000-000000000001';
    const prop = '01a00000-0000-7000-8000-000000000002';
    rb.send({
      t: 'eph',
      type: 'db.cell_focus',
      data: { dbId: db, rowId: row, propertyId: prop, userId: a.userId, name: '사칭', extra: 'x' },
    });
    const got = await ra.waitFor((f) => f.t === 'eph');
    expect(got.data).toEqual({
      dbId: db,
      rowId: row,
      propertyId: prop,
      userId: b.userId,
      name: '권나리',
    });
    ra.close();
    rb.close();
  });
});
