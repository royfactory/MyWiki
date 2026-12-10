import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import {
  API,
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  uniq,
  type Session,
} from '../support/api';
import { stored, textOf, walk } from '../support/editor';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { png } from '../support/images';
import { pdfText } from '../support/pdftext';
import { openDoc, sleep, until } from '../support/realtime';
import { docx, unzipNames } from '../support/samples';
import { appendBlocks, cdoc, replaceBlocks, ulid } from '../support/ydoc';

// QA 5차 — 03 미확인 줄 중 서버(API·DB) 쪽 조건
// WS-01 워크스페이스 격리, LINK-01 최근 협업자 우선, COL-05 첨부·목차 추출, SRCH-01 정렬·p95, SRCH-02 DB 속성·필터·마지막 수정자,
// SRCH-04 재구축 중 검색, VER-04 백링크에서 빠짐, IO-02 이미지·도형·머리글, IO-04 첨부 포함, IO-05 배율·하위 포함,
// FILE-03 버전 참조 첨부 유지, ADM-04 감사 로그 종류, NOTI-02 해결 알림
const req = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
const JSZip = req('jszip');
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 서지후
let ed: Session; // 윤서연(멤버, 편집)
let vw: Session; // 권나리(멤버 아님)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('seo.jihoo');
  ed = await loginApi('yoon.seoyeon');
  vw = await loginApi('kwon.nari');
  ts = await createTeamspace(owner, {
    name: `QA5 API ${uniq()}`,
    visibility: 'closed',
    memberRole: 'edit',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [{ subjectType: 'user', subjectId: uid('yoon.seoyeon') }],
  });
});
test.afterAll(async () => {
  for (const s of [owner, ed, vw]) await s?.dispose();
});

async function uploadImage(s: Session, pageId: string, color = { r: 10, g: 120, b: 200 }) {
  const buf = await png(40, 30, color);
  const r = await s.call('POST', '/files/uploads', {
    pageId,
    name: `그림${uniq()}.png`,
    size: buf.length,
    mime: 'image/png',
  });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  const put = await fetch(new URL(r.body.upload.url, BASE_URL), {
    method: 'PUT',
    headers: r.body.upload.headers,
    body: new Uint8Array(buf),
  });
  expect(put.status).toBeLessThan(300);
  expect((await s.call('POST', `/files/${r.body.file.id}/complete`)).status).toBeLessThan(300);
  return r.body.file.id as string;
}
function imageBlock(fileId: string) {
  const e = new Y.XmlElement('image');
  e.setAttribute('blockId', ulid());
  e.setAttribute('fileId', fileId);
  return e;
}
async function waitJob(s: Session, path: string, timeout = 180_000) {
  let job: any;
  await until(
    async () => {
      job = (await s.call('GET', path)).body;
      return ['done', 'failed', 'canceled'].includes(job.status);
    },
    timeout,
    path,
  );
  return job;
}
async function exportJob(s: Session, body: Record<string, unknown>) {
  const r = await s.call('POST', '/exports', body);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  const job = await waitJob(s, `/exports/${r.body.id ?? r.body.job?.id}`);
  expect(job.status, JSON.stringify(job.error)).toBe('done');
  const dl = (await s.call('GET', `/exports/${job.id}/download`)).body;
  return { job, buf: Buffer.from(await (await fetch(new URL(dl.url, BASE_URL))).arrayBuffer()) };
}
const ioReset = () => {
  const keys = ['rl:import*', 'rl:export*', 'rl:upload*', 'rl:search*'].flatMap((p) =>
    redisCli('--scan', '--pattern', p).split('\n').filter(Boolean),
  );
  if (keys.length) redisCli('DEL', ...keys);
};
test.beforeEach(() => ioReset());

test.describe('WS-01 워크스페이스 격리', () => {
  test('WS-01 다른 워크스페이스의 팀스페이스·페이지는 (멤버 행이 있어도) REST·검색·트리·멘션에서 보이지 않고, 그 워크스페이스 사용자도 이쪽을 못 본다', async () => {
    const tag = uniq('ws');
    const t2 = await createTeamspace(owner, {
      name: `QA5 다른회사 ${tag}`,
      visibility: 'open',
      nonmemberRole: 'view',
    });
    const p2 = await createPage(owner, { teamspaceId: t2.id }, `다른회사 ${tag}`);
    const d = await openDoc(owner, p2.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: [`다른회사비밀${tag}`] }]);
    await until(
      async () => textOf(await stored(owner, p2.id)).includes('다른회사비밀'),
      10_000,
      'saved',
    );
    d.destroy();
    const ws1 = psql('SELECT id FROM workspaces ORDER BY created_at LIMIT 1');
    const ws2 = psql('SELECT gen_random_uuid()');
    const otherEmail = `qa5-${tag}@sae-a.test`;
    psql(
      `INSERT INTO workspaces (id, name, slug) VALUES ('${ws2}', 'QA5 다른 회사', 'qa5-${tag}')`,
    );
    psql(
      `INSERT INTO users (id, email, password_hash, name) SELECT gen_random_uuid(), '${otherEmail}', password_hash, 'QA5 외부인' FROM users WHERE email='${email('admin')}'`,
    );
    const u2 = psql(`SELECT id FROM users WHERE email='${otherEmail}'`);
    psql(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ws2}', '${u2}', 'owner')`,
    );
    const moveTables = [
      'pages',
      'page_documents',
      'search_docs',
      'page_versions',
      'page_headings',
      'page_mentions',
      'page_links',
      'page_followers',
      'page_visits',
      'page_grants',
    ];
    const pageCol = (t: string) =>
      t === 'pages' ? 'id' : t === 'page_links' ? 'source_page_id' : 'page_id';
    const setWs = (to: string) => {
      psql(`UPDATE teamspaces SET workspace_id='${to}' WHERE id='${t2.id}'`);
      for (const t of moveTables)
        psql(
          `UPDATE ${t} SET workspace_id='${to}' WHERE ${pageCol(t)} IN (SELECT id FROM pages WHERE teamspace_id='${t2.id}')`,
        );
    };
    let other: Session | null = null;
    try {
      setWs(ws2);
      psql(
        `INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role) VALUES ('${t2.id}', 'user', '${u2}', 'owner') ON CONFLICT DO NOTHING`,
      );
      const seedPage = psql(
        `SELECT id FROM pages WHERE workspace_id='${ws1}' AND title='품질 관리 매뉴얼' LIMIT 1`,
      );
      // 이쪽 사용자(서지후: 원래 소유자 멤버 행이 남아 있다)
      expect((await owner.call('GET', `/pages/${p2.id}`)).status).toBe(404);
      expect((await owner.call('GET', `/teamspaces/${t2.id}/tree`)).status).toBe(404);
      expect(JSON.stringify((await owner.call('GET', '/teamspaces')).body)).not.toContain(t2.id);
      expect(
        JSON.stringify((await owner.call('POST', '/search', { q: `다른회사비밀${tag}` })).body),
      ).not.toContain(p2.id);
      expect(
        JSON.stringify(
          (await owner.call('GET', `/search/quick?q=${encodeURIComponent(`다른회사 ${tag}`)}`))
            .body,
        ),
      ).not.toContain(p2.id);
      expect(
        JSON.stringify(
          (await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent('QA5 외부인')}`)).body,
        ),
      ).not.toContain(u2);
      expect((await owner.call('POST', '/collab/tickets', { pageId: p2.id })).status).toBe(404);
      // 저쪽 사용자
      other = await loginApi(otherEmail.replace('@sae-a.test', ''));
      expect((await other.call('GET', `/pages/${p2.id}`)).status).toBe(200);
      expect((await other.call('GET', `/pages/${seedPage}`)).status).toBe(404);
      const tsl = JSON.stringify((await other.call('GET', '/teamspaces')).body);
      expect(tsl).toContain(t2.id);
      expect(tsl).not.toContain(ts.id);
      expect(
        JSON.stringify((await other.call('POST', '/search', { q: '품질 관리' })).body),
      ).not.toContain(seedPage);
      expect(
        JSON.stringify(
          (await other.call('GET', `/mentions/suggest?q=${encodeURIComponent('서지후')}`)).body,
        ),
      ).not.toContain(uid('seo.jihoo'));
    } finally {
      await other?.dispose();
      psql(`DELETE FROM teamspace_members WHERE teamspace_id='${t2.id}' AND subject_id='${u2}'`);
      setWs(ws1);
      psql(`DELETE FROM sessions WHERE user_id='${u2}'`);
      psql(`DELETE FROM workspace_members WHERE workspace_id='${ws2}'`);
      psql(`DELETE FROM users WHERE id='${u2}'`);
      psql(`DELETE FROM workspaces WHERE id='${ws2}'`);
    }
  });
});

test.describe('LINK-01 · COL-05', () => {
  test('LINK-01 사람 자동완성은 최근 함께 일한 사람(내가 본 페이지의 편집자) 우선', async () => {
    const me = await loginApi('oh.sungmin');
    const a = await loginApi('jung.hyejin');
    const b = await loginApi('park.minsu');
    try {
      const open = await createTeamspace(a, {
        name: `QA5 협업 ${uniq()}`,
        visibility: 'open',
        nonmemberRole: 'view',
      });
      const pa = await createPage(a, { teamspaceId: open.id }, `정혜진 편집 ${uniq()}`);
      const pb = await createPage(b, { teamspaceId: open.id }, `박민수 편집 ${uniq()}`).catch(
        async () => {
          await a.call('POST', `/teamspaces/${open.id}/members`, {
            members: [{ subjectType: 'user', subjectId: uid('park.minsu') }],
          });
          return createPage(b, { teamspaceId: open.id }, `박민수 편집 ${uniq()}`);
        },
      );
      const first = async () =>
        ((await me.call('GET', '/mentions/suggest?q=')).body.users as any[]).map((u) => u.id);
      expect((await me.call('POST', `/pages/${pa.id}/visit`)).status).toBe(204);
      await expect.poll(async () => (await first())[0]).toBe(uid('jung.hyejin'));
      await sleep(1100);
      expect((await me.call('POST', `/pages/${pb.id}/visit`)).status).toBe(204);
      await expect.poll(async () => (await first())[0]).toBe(uid('park.minsu'));
      expect((await first()).slice(0, 2)).toEqual([uid('park.minsu'), uid('jung.hyejin')]);
    } finally {
      for (const s of [me, a, b]) await s.dispose();
    }
  });

  test('COL-05 저장하면 검색 텍스트·멘션·페이지 링크·첨부 참조·목차(제목 블록)가 함께 추출된다', async () => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `링크대상 ${uniq()}`);
    const p = await createPage(owner, { teamspaceId: ts.id }, `추출 ${uniq()}`);
    const fileId = await uploadImage(owner, p.id);
    const tag = uniq('x');
    const d = await openDoc(owner, p.id);
    d.doc.transact(() => {
      // 제목 블록: 편집기(y-prosemirror)처럼 level을 숫자로 둔다
      const h = new Y.XmlElement('heading');
      h.setAttribute('blockId', ulid());
      h.setAttribute('level', 2 as any);
      h.insert(0, [new Y.XmlText(`목차제목${tag}`)]);
      d.doc.getXmlFragment('default').insert(0, [h]);
      appendBlocks(d.doc, [
        {
          type: 'paragraph',
          parts: [
            `본문추출${tag} `,
            { mention: { kind: 'user', id: uid('yoon.seoyeon') } },
            ' ',
            { mention: { kind: 'page', id: target.id } },
          ],
        },
      ]);
      const frag = d.doc.getXmlFragment('default');
      frag.insert(frag.length, [imageBlock(fileId)]);
    });
    const q = (sql: string) => psql(sql);
    await until(
      () =>
        q(
          `SELECT count(*) FROM page_attachments WHERE page_id='${p.id}' AND file_id='${fileId}'`,
        ) === '1',
      15_000,
      'attachment',
    );
    expect(q(`SELECT text FROM page_headings WHERE page_id='${p.id}'`)).toBe(`목차제목${tag}`);
    expect(q(`SELECT level FROM page_headings WHERE page_id='${p.id}'`)).toBe('2');
    expect(
      q(
        `SELECT count(*) FROM page_mentions WHERE page_id='${p.id}' AND user_id='${uid('yoon.seoyeon')}'`,
      ),
    ).toBe('1');
    expect(
      q(
        `SELECT count(*) FROM page_links WHERE source_page_id='${p.id}' AND target_page_id='${target.id}'`,
      ),
    ).toBe('1');
    expect(
      q(
        `SELECT position('본문추출${tag}' in body_text) > 0 FROM search_docs WHERE page_id='${p.id}'`,
      ),
    ).toBe('t');
    // 지우면 함께 빠진다(같은 저장)
    replaceBlocks(d.doc, [{ type: 'paragraph', parts: ['비움'] }]);
    await until(
      () => q(`SELECT count(*) FROM page_attachments WHERE page_id='${p.id}'`) === '0',
      15_000,
      'attachment removed',
    );
    expect(q(`SELECT count(*) FROM page_headings WHERE page_id='${p.id}'`)).toBe('0');
    expect(q(`SELECT count(*) FROM page_mentions WHERE page_id='${p.id}'`)).toBe('0');
    expect(q(`SELECT count(*) FROM page_links WHERE source_page_id='${p.id}'`)).toBe('0');
    expect(
      q(`SELECT position('본문추출' in body_text) FROM search_docs WHERE page_id='${p.id}'`),
    ).toBe('0');
    d.destroy();
  });
});

test.describe('SRCH-01 · SRCH-02 · SRCH-04', () => {
  test('SRCH-01 빠른 검색 정렬: 제목 일치도 → 최근 방문 → 최근 수정, 결과 p95 300ms 이하(프록시 경유 30회)', async () => {
    const k = uniq('정렬');
    const exact = await createPage(owner, { teamspaceId: ts.id }, k);
    const visited = await createPage(owner, { teamspaceId: ts.id }, `${k} 부록`);
    await sleep(50);
    const edited = await createPage(owner, { teamspaceId: ts.id }, `${k} 기타`);
    await sleep(50);
    expect((await owner.call('POST', `/pages/${visited.id}/visit`)).status).toBe(204);
    const r = await owner.call('GET', `/search/quick?q=${encodeURIComponent(k)}&limit=10`);
    expect((r.body.items as any[]).map((i) => i.page.id)).toEqual([
      exact.id,
      visited.id,
      edited.id,
    ]);
    const lat: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      const x = await owner.call(
        'GET',
        `/search/quick?q=${encodeURIComponent(i % 2 ? k : '품질')}&limit=10`,
      );
      lat.push(performance.now() - t0);
      expect(x.status).toBe(200);
    }
    lat.sort((a, b) => a - b);
    const p95 = lat[Math.ceil(lat.length * 0.95) - 1]!;
    test.info().annotations.push({
      type: 'metric',
      description: `빠른 검색 p50 ${lat[14]!.toFixed(0)}ms p95 ${p95.toFixed(0)}ms (페이지 ${psql('SELECT count(*) FROM pages')}개)`,
    });
    expect(p95).toBeLessThan(300);
  });

  test('SRCH-02 DB 속성 텍스트 검색(행), 필터 작성자·편집자·종류·수정 날짜(7일·30일·직접), 결과에 마지막 수정자·시각', async () => {
    const tag = uniq('속성');
    const dbr = await owner.call('POST', '/databases', {
      teamspaceId: ts.id,
      title: `검색DB ${tag}`,
    });
    expect(dbr.status, JSON.stringify(dbr.body)).toBe(201);
    const db = dbr.body.database;
    const prop = await owner.call('POST', `/databases/${db.id}/properties`, {
      name: '메모',
      type: 'text',
    });
    const row = await owner.call('POST', `/databases/${db.id}/rows`, {});
    expect(row.status).toBe(201);
    expect(
      (
        await owner.call('PATCH', `/databases/${db.id}/rows/${row.body.row.id}/values`, {
          values: { [prop.body.property.id]: `DB값${tag}` },
        })
      ).status,
    ).toBeLessThan(300);
    // 페이지: 서지후가 만들고 윤서연이 편집
    const p = await createPage(owner, { teamspaceId: ts.id }, `검색페이지 ${tag}`);
    const d = await openDoc(ed, p.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: [`본문값${tag} DB값${tag}`] }]);
    const search = (q: string, filters: Record<string, unknown> = {}) =>
      owner.call('POST', '/search', { q, filters });
    const ids = async (q: string, f: Record<string, unknown> = {}) =>
      ((await search(q, f)).body.items as any[]).map((i) => i.page.id);
    await until(async () => (await ids(`DB값${tag}`)).length >= 2, 20_000, 'indexed');
    d.destroy();
    const hits = (await search(`DB값${tag}`)).body.items as any[];
    const rowHit = hits.find((h) => h.page.id === row.body.row.id);
    expect(rowHit, JSON.stringify(hits).slice(0, 500)).toBeTruthy();
    expect(rowHit.page.kind).toBe('row');
    expect(
      rowHit.snippets.some((s: any) => s.field === 'db' && s.text.includes(`DB값${tag}`)),
    ).toBe(true);
    const pageHit = hits.find((h) => h.page.id === p.id);
    expect(pageHit.updatedBy?.name).toBe('윤서연');
    expect(Math.abs(Date.parse(pageHit.updatedAt) - Date.now())).toBeLessThan(10 * 60_000);
    // 종류
    expect(await ids(`DB값${tag}`, { kinds: ['row'] })).toEqual([row.body.row.id]);
    expect(await ids(`DB값${tag}`, { kinds: ['page'] })).toEqual([p.id]);
    // 작성자·편집자
    expect(await ids(`본문값${tag}`, { authorIds: [uid('seo.jihoo')] })).toEqual([p.id]);
    expect(await ids(`본문값${tag}`, { authorIds: [uid('yoon.seoyeon')] })).toEqual([]);
    expect(await ids(`본문값${tag}`, { editorIds: [uid('yoon.seoyeon')] })).toEqual([p.id]);
    expect(await ids(`본문값${tag}`, { editorIds: [uid('kwon.nari')] })).toEqual([]);
    // 수정 날짜
    for (const u of ['7d', '30d'])
      expect(await ids(`본문값${tag}`, { updated: u })).toEqual([p.id]);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(await ids(`본문값${tag}`, { updated: { from: future } })).toEqual([]);
    expect(await ids(`본문값${tag}`, { updated: { to: future } })).toEqual([p.id]);
    // 오래된 수정(40일 전)은 30d에서 빠진다
    psql(`UPDATE search_docs SET updated_at = now() - interval '40 days' WHERE page_id='${p.id}'`);
    expect(await ids(`본문값${tag}`, { updated: '30d' })).toEqual([]);
  });

  test('SRCH-04 전체 색인 재구축 명령(pnpm search:reindex) 중에도 검색이 동작한다', async () => {
    test.setTimeout(300_000);
    const tag = uniq('재구축');
    const p = await createPage(owner, { teamspaceId: ts.id }, `재구축대상 ${tag}`);
    // 재구축이 몇 초 걸리도록 페이지를 늘린다
    for (let i = 0; i < 1200; i += 12)
      await Promise.all(
        Array.from({ length: 12 }, (_, k) =>
          createPage(owner, { teamspaceId: ts.id }, `재구축채움 ${i + k}`),
        ),
      );
    await until(
      async () =>
        JSON.stringify(
          (await owner.call('POST', '/search', { q: `재구축대상 ${tag}` })).body,
        ).includes(p.id),
      15_000,
      'indexed',
    );
    const serverDir = fileURLToPath(new URL('../../../apps/server/', import.meta.url));
    const child = spawn(process.execPath, ['dist/cli/reindex-search.js'], {
      cwd: serverDir,
      env: process.env,
    });
    let out = '';
    child.stdout.on('data', (b) => (out += String(b)));
    child.stderr.on('data', (b) => (out += String(b)));
    const exited = new Promise<number>((r) => child.on('exit', (c) => r(c ?? -1)));
    let done = false;
    void exited.then(() => (done = true));
    const during: Array<{ ok: boolean; ms: number }> = [];
    const t0 = Date.now();
    while (!done) {
      const s0 = Date.now();
      const r = await owner.call('POST', '/search', { q: `재구축대상 ${tag}` });
      if (!done)
        during.push({
          ok: r.status === 200 && JSON.stringify(r.body).includes(p.id),
          ms: Date.now() - s0,
        });
      // QA6: 검색 한도(사용자당 분당 240)를 넘지 않게(재구축이 1분을 넘으면 30ms 간격은 429)
      await sleep(300);
    }
    const code = await exited;
    test.info().annotations.push({
      type: 'metric',
      description: `재구축 ${Date.now() - t0}ms, 그동안 검색 ${during.length}회 (최대 ${Math.max(...during.map((x) => x.ms))}ms) · ${out.trim().split('\n').pop()}`,
    });
    expect(code, out).toBe(0);
    expect(out).toMatch(/search reindexed: \d+ pages/);
    expect(during.length).toBeGreaterThanOrEqual(3);
    expect(during.every((x) => x.ok)).toBe(true);
  });
});

test.describe('VER-04 · FILE-03', () => {
  test('VER-04 삭제하면 하위와 함께 휴지통, 언급하던 페이지의 백링크 목록에서 즉시 빠진다', async () => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `백링크받는 ${uniq()}`);
    const a = await createPage(owner, { teamspaceId: ts.id }, `언급페이지 ${uniq()}`);
    const kid = await createPage(owner, { parentId: a.id }, `언급하위 ${uniq()}`);
    for (const id of [a.id, kid.id]) {
      const d = await openDoc(owner, id);
      appendBlocks(d.doc, [
        { type: 'paragraph', parts: ['참고 ', { mention: { kind: 'page', id: target.id } }] },
      ]);
      await until(
        async () => JSON.stringify(await stored(owner, id)).includes(target.id),
        10_000,
        'saved',
      );
      d.destroy();
    }
    await until(
      async () => (await ed.call('GET', `/pages/${target.id}/backlinks`)).body.total === 2,
      15_000,
      'backlinks 2',
    );
    expect((await owner.call('DELETE', `/pages/${a.id}`)).status).toBeLessThan(300);
    const t0 = Date.now();
    const bl = (await ed.call('GET', `/pages/${target.id}/backlinks`)).body;
    test.info().annotations.push({
      type: 'metric',
      description: `삭제 직후 백링크 ${bl.total}개 (${Date.now() - t0}ms)`,
    });
    expect(bl.total).toBe(0);
    expect((await ed.call('GET', `/pages/${kid.id}`)).status).toBe(404);
    // 복원하면 다시 나온다
    expect((await owner.call('POST', `/trash/${a.id}/restore`, {})).status).toBeLessThan(300);
    await expect
      .poll(async () => (await ed.call('GET', `/pages/${target.id}/backlinks`)).body.total)
      .toBe(2);
  });

  test('FILE-03 영구 삭제: 그 페이지만 쓰던 첨부는 지우고, 다른 페이지의 버전 기록이 참조하는 첨부는 남긴다', async () => {
    test.setTimeout(180_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `영구삭제원본 ${uniq()}`);
    const q = await createPage(owner, { teamspaceId: ts.id }, `버전보관 ${uniq()}`);
    const only = await uploadImage(owner, p.id, { r: 200, g: 0, b: 0 });
    const shared = await uploadImage(owner, p.id, { r: 0, g: 200, b: 0 });
    const dp = await openDoc(owner, p.id);
    dp.doc.transact(() => {
      const f = dp.doc.getXmlFragment('default');
      f.insert(f.length, [imageBlock(only), imageBlock(shared)]);
    });
    // Q에도 같은 그림을 넣고 버전 스냅샷을 남긴 뒤 현재 본문에서는 뺀다
    const dq = await openDoc(owner, q.id);
    dq.doc.transact(() => {
      const f = dq.doc.getXmlFragment('default');
      f.insert(f.length, [imageBlock(shared)]);
    });
    await until(
      () => psql(`SELECT count(*) FROM page_attachments WHERE page_id='${q.id}'`) === '1',
      15_000,
      'q attach',
    );
    await until(
      () => redisCli('HGET', `collab:edit:${q.id}`, 'last') !== '',
      10_000,
      'edit recorded',
    );
    const old = String(Date.now() - 11 * 60_000);
    redisCli('HSET', `collab:edit:${q.id}`, 'last', old, 'first', old);
    await until(
      () =>
        psql(
          `SELECT count(*) FROM version_attachments va JOIN page_versions v ON v.id=va.version_id WHERE v.page_id='${q.id}' AND va.file_id='${shared}'`,
        ) === '1',
      90_000,
      'version snapshot',
    );
    replaceBlocks(dq.doc, [{ type: 'paragraph', parts: ['그림 뺌'] }]);
    await until(
      () => psql(`SELECT count(*) FROM page_attachments WHERE page_id='${q.id}'`) === '0',
      15_000,
      'q detach',
    );
    dp.destroy();
    dq.destroy();
    expect((await owner.call('DELETE', `/pages/${p.id}`)).status).toBeLessThan(300);
    const purge = await owner.call('DELETE', `/trash/${p.id}`);
    expect(purge.status, JSON.stringify(purge.body)).toBeLessThan(300);
    await expect.poll(() => psql(`SELECT count(*) FROM files WHERE id='${only}'`)).toBe('0');
    expect(psql(`SELECT count(*) FROM files WHERE id='${shared}'`)).toBe('1');
    // 버전 기록은 그 그림을 계속 가리킨다(파일 행이 남아 있어야 미리 보기에서 열린다)
    const v = (await owner.call('GET', `/pages/${q.id}/versions`)).body.items[0];
    const vd = await owner.call('GET', `/versions/${v.id}`);
    expect(vd.status).toBe(200);
    expect(JSON.stringify(vd.body)).toContain(shared);
  });
});

/** 이미지·도형·머리글이 있는 docx (samples.docx() 위에 덧붙인다) */
async function richDocx(): Promise<Buffer> {
  const z = await JSZip.loadAsync(await docx());
  let doc: string = await z.file('word/document.xml').async('string');
  doc = doc.replace(
    '<w:document ',
    '<w:document xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ',
  );
  const img =
    '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="285750"/><wp:docPr id="1" name="그림 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="a.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const shape =
    '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="2" name="도형 2"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr/><wps:txbx><w:txbxContent><w:p><w:r><w:t>상자글</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice></mc:AlternateContent></w:r></w:p>';
  doc = doc.replace(
    '</w:body>',
    `${img}${shape}<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr1"/></w:sectPr></w:body>`,
  );
  z.file('word/document.xml', doc);
  let rels: string = await z.file('word/_rels/document.xml.rels').async('string');
  rels = rels.replace(
    '</Relationships>',
    '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/><Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
  );
  z.file('word/_rels/document.xml.rels', rels);
  z.file('word/media/image1.png', await png(40, 30));
  z.file(
    'word/header1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>회사 머리글</w:t></w:r></w:p></w:hdr>',
  );
  let ct: string = await z.file('[Content_Types].xml').async('string');
  ct = ct.replace(
    '<Default Extension="xml"',
    '<Default Extension="png" ContentType="image/png"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Default Extension="xml"',
  );
  z.file('[Content_Types].xml', ct);
  return z.generateAsync({ type: 'nodebuffer' });
}

test.describe('IO-02 · IO-04 · IO-05', () => {
  test('IO-02 docx 이미지는 이미지 블록(파일 업로드)으로, 도형·머리글·각주는 변환 못 한 요소 목록에', async () => {
    test.setTimeout(180_000);
    const buf = await richDocx();
    const u = await owner.call('POST', '/imports/uploads', {
      kind: 'docx',
      name: '그림보고서.docx',
      size: buf.length,
    });
    expect(u.status, JSON.stringify(u.body)).toBeLessThan(300);
    expect(
      (
        await fetch(new URL(u.body.upload.url, BASE_URL), {
          method: 'PUT',
          headers: u.body.upload.headers,
          body: new Uint8Array(buf),
        })
      ).status,
    ).toBeLessThan(300);
    const j = await owner.call('POST', '/imports', {
      kind: 'docx',
      uploadId: u.body.uploadId,
      target: { teamspaceId: ts.id },
    });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    const job = await waitJob(owner, `/imports/${j.body.id ?? j.body.job?.id}`);
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const doc = await stored(owner, job.rootPageId ?? job.createdPageIds[0]);
    let imgs = 0;
    walk(doc, (n) => n.type === 'image' && n.attrs?.fileId && imgs++);
    expect(imgs).toBe(1);
    const warn = JSON.stringify(job.report.warnings);
    test.info().annotations.push({ type: 'note', description: `warnings ${warn.slice(0, 400)}` });
    for (const c of ['docx_shape', 'docx_header_footer', 'docx_footnote'])
      expect(warn, c).toContain(c);
  });

  test('IO-04 하위 포함 Markdown zip: "첨부 포함"을 고르면 그림 파일이 들어가고, 안 고르면 빠진다', async () => {
    test.setTimeout(240_000);
    const root = await createPage(owner, { teamspaceId: ts.id }, `첨부내보내기 ${uniq()}`);
    await createPage(owner, { parentId: root.id }, '하위 문서');
    const f = await uploadImage(owner, root.id);
    const d = await openDoc(owner, root.id);
    d.doc.transact(() => {
      appendBlocks(d.doc, [{ type: 'paragraph', parts: ['그림 있음'] }]);
      const frag = d.doc.getXmlFragment('default');
      frag.insert(frag.length, [imageBlock(f)]);
    });
    await until(
      () => psql(`SELECT count(*) FROM page_attachments WHERE page_id='${root.id}'`) === '1',
      15_000,
      'attach',
    );
    d.destroy();
    const withA = await exportJob(owner, {
      kind: 'markdown',
      pageId: root.id,
      options: { includeChildren: true, includeAttachments: true },
    });
    const withoutA = await exportJob(owner, {
      kind: 'markdown',
      pageId: root.id,
      options: { includeChildren: true, includeAttachments: false },
    });
    const n1 = await unzipNames(withA.buf);
    const n2 = await unzipNames(withoutA.buf);
    test.info().annotations.push({
      type: 'note',
      description: `첨부 포함 ${JSON.stringify(n1)} · 미포함 ${JSON.stringify(n2)}`,
    });
    expect(n1.some((n) => /\.png$/i.test(n))).toBe(true);
    expect(n2.some((n) => /\.png$/i.test(n))).toBe(false);
  });

  test('IO-05 PDF 배율(0.5 ↔ 2)로 쪽 수가 바뀌고, 하위 포함을 고르면 하위 페이지 본문도 들어간다', async () => {
    test.setTimeout(300_000);
    const root = await createPage(owner, { teamspaceId: ts.id }, `PDF배율 ${uniq()}`);
    const kid = await createPage(owner, { parentId: root.id }, `PDF하위 ${uniq()}`);
    const d = await openDoc(owner, root.id);
    appendBlocks(
      d.doc,
      Array.from({ length: 60 }, (_, i) => ({
        type: 'paragraph' as const,
        parts: [`배율 문단 ${i} 긴 글 `.repeat(4)],
      })),
    );
    const dk = await openDoc(owner, kid.id);
    appendBlocks(dk.doc, [{ type: 'paragraph', parts: ['HAJOOMUNDAN'] }]);
    await until(
      async () => textOf(await stored(owner, kid.id)).includes('HAJOOMUNDAN'),
      10_000,
      'kid saved',
    );
    await until(
      async () => textOf(await stored(owner, root.id)).includes('배율 문단 59'),
      10_000,
      'root saved',
    );
    d.destroy();
    dk.destroy();
    const small = await exportJob(owner, { kind: 'pdf', pageId: root.id, options: { scale: 0.5 } });
    const big = await exportJob(owner, { kind: 'pdf', pageId: root.id, options: { scale: 2 } });
    const pdfPages = (b: Buffer) =>
      (b.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    test.info().annotations.push({
      type: 'metric',
      description: `배율 0.5 → PDF ${pdfPages(small.buf)}쪽(job.pageCount ${small.job.pageCount}), 2 → PDF ${pdfPages(big.buf)}쪽(job.pageCount ${big.job.pageCount})`,
    });
    expect(pdfPages(big.buf)).toBeGreaterThan(pdfPages(small.buf));
    expect(pdfText(small.buf).join(' ')).not.toContain('HAJOOMUNDAN');
    const withKids = await exportJob(owner, {
      kind: 'pdf',
      pageId: root.id,
      options: { includeChildren: true },
    });
    expect(pdfText(withKids.buf).join(' ')).toContain('HAJOOMUNDAN');
  });
});

test.describe('ADM-04 · NOTI-02', () => {
  test('ADM-04 감사 로그 종류: 권한 부여·변경·상속 끊기, 영구 삭제, 내보내기, 가져오기, 역할 변경, 비활성화, 팀스페이스 생성·삭제·멤버 변경, 관리자 비공개 참여, 설정 변경', async () => {
    test.setTimeout(240_000);
    const admin = await loginApi('admin');
    const since = new Date(Date.now() - 2_000).toISOString();
    try {
      const t = await createTeamspace(owner, { name: `QA5 감사 ${uniq()}`, visibility: 'closed' });
      await owner.call('POST', `/teamspaces/${t.id}/members`, {
        members: [{ subjectType: 'user', subjectId: uid('kwon.nari') }],
      });
      await owner.call('DELETE', `/teamspaces/${t.id}/members/${uid('kwon.nari')}`);
      const p = await createPage(owner, { teamspaceId: t.id }, `감사 ${uniq()}`);
      const g = await owner.call('POST', `/pages/${p.id}/grants`, {
        subjectType: 'user',
        subjectId: uid('kwon.nari'),
        role: 'view',
      });
      const gid = ((await owner.call('GET', `/pages/${p.id}/access`)).body.entries as any[]).find(
        (e) => e.subject.id === uid('kwon.nari'),
      )?.source?.grantId;
      void g;
      await owner.call('PATCH', `/pages/${p.id}/grants/${gid}`, { role: 'comment' });
      await owner.call('PUT', `/pages/${p.id}/inherit`, { inherit: false });
      await exportJob(owner, { kind: 'markdown', pageId: p.id });
      const imp = await (async () => {
        const buf = Buffer.from('# 감사 가져오기\n');
        const u = await owner.call('POST', '/imports/uploads', {
          kind: 'markdown',
          name: 'a.md',
          size: buf.length,
        });
        await fetch(new URL(u.body.upload.url, BASE_URL), {
          method: 'PUT',
          headers: u.body.upload.headers,
          body: new Uint8Array(buf),
        });
        const j = await owner.call('POST', '/imports', {
          kind: 'markdown',
          uploadId: u.body.uploadId,
          target: { teamspaceId: t.id },
        });
        return waitJob(owner, `/imports/${j.body.id ?? j.body.job?.id}`);
      })();
      expect(imp.status).toBe('done');
      const doomed = await createPage(owner, { teamspaceId: t.id }, `영구삭제 ${uniq()}`);
      await owner.call('DELETE', `/pages/${doomed.id}`);
      await owner.call('DELETE', `/trash/${doomed.id}`);
      expect(
        (await admin.call('POST', `/admin/teamspaces/${t.id}/join-as-admin`)).status,
      ).toBeLessThan(300);
      const mgr = psql(`SELECT id FROM users WHERE email='${email('manager')}'`);
      const mrole = psql(`SELECT role FROM workspace_members WHERE user_id='${mgr}'`);
      const target = psql(`SELECT id FROM users WHERE email='${email('jung.hyejin')}'`);
      expect(
        (await admin.call('PATCH', `/admin/members/${target}`, { role: 'admin' })).status,
        'role',
      ).toBeLessThan(300);
      expect(
        (await admin.call('PATCH', `/admin/members/${target}`, { role: 'member' })).status,
      ).toBeLessThan(300);
      void mrole;
      const ws = (await admin.call('GET', '/admin/workspace')).body;
      expect(
        (
          await admin.call('PATCH', '/admin/workspace', {
            settings: { reviewMonths: ws.settings?.reviewMonths === 7 ? 6 : 7 },
          })
        ).status,
        'settings',
      ).toBeLessThan(300);
      // QA6: 기본 검토 주기를 원래 값으로 되돌린다(남기면 m3-perm-search VRF-01 "기본 6개월"이 뒤 실행에서 깨진다)
      await admin.call('PATCH', '/admin/workspace', {
        settings: { reviewMonths: ws.settings?.reviewMonths ?? 6 },
      });
      const del = await admin.call('DELETE', `/admin/teamspaces/${t.id}`);
      expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
      // 비활성화: 일회용 사용자 대신 기존 사용자를 잠깐 비활성화했다 되돌린다
      const deact = await admin.call('PATCH', `/admin/members/${uid('kwon.nari')}`, {
        active: false,
      });
      const react = await admin.call('PATCH', `/admin/members/${uid('kwon.nari')}`, {
        active: true,
      });
      test.info().annotations.push({
        type: 'note',
        description: `비활성화 ${deact.status} 재활성 ${react.status}`,
      });
      const logs = (
        await admin.call('GET', `/admin/audit-logs?from=${encodeURIComponent(since)}&limit=200`)
      ).body.items as any[];
      const acts = new Set(logs.map((l) => l.action));
      test
        .info()
        .annotations.push({ type: 'note', description: `기록된 종류 ${[...acts].join(', ')}` });
      for (const a of [
        'page.grant_added',
        'page.grant_changed',
        'page.inherit_changed',
        'page.purged',
        'page.exported',
        'page.imported',
        'member.role_changed',
        'member.deactivated',
        'teamspace.created',
        'teamspace.deleted',
        'teamspace.members_added',
        'teamspace.member_removed',
        'teamspace.admin_joined',
        'workspace.settings_changed',
      ])
        expect(acts.has(a), a).toBe(true);
    } finally {
      await admin.call('PATCH', `/admin/members/${uid('kwon.nari')}`, { active: true });
      await admin.dispose();
    }
  });

  test('NOTI-02 팔로우한 페이지의 댓글이 해결되면 팔로워에게 해결 알림(본문 편집은 알림 없음)', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `해결알림 ${uniq()}`);
    expect((await ed.call('PUT', `/pages/${p.id}/follow`)).status).toBeLessThan(300);
    const c = await owner.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('해결할 댓글'),
    });
    await ed.call('POST', '/notifications/read', { all: true });
    expect(
      (await owner.call('POST', `/comment-threads/${c.body.thread.id}/resolve`)).status,
    ).toBeLessThan(300);
    let n: any;
    await until(
      async () => {
        const items = (await ed.call('GET', '/notifications?limit=50')).body.items as any[];
        n = items.find((x) => x.pageId === p.id && !x.readAt && x.data?.event === 'resolved');
        return !!n;
      },
      10_000,
      'resolve noti',
    );
    test.info().annotations.push({
      type: 'note',
      description: `해결 알림 ${JSON.stringify(n).slice(0, 300)}`,
    });
    expect(JSON.stringify(n)).toMatch(/resolved/);
    // 본문 편집은 알림 없음
    await ed.call('POST', '/notifications/read', { all: true });
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: ['편집만'] }]);
    await until(async () => textOf(await stored(owner, p.id)).includes('편집만'), 10_000, 'saved');
    d.destroy();
    await sleep(3_000);
    expect(
      ((await ed.call('GET', '/notifications?limit=50')).body.items as any[]).filter(
        (x) => x.pageId === p.id && !x.readAt,
      ),
    ).toHaveLength(0);
  });
});

void API;
