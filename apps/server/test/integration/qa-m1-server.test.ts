import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  client,
  connectRt,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

// QA M1 서버 몫: B4(스토리지 URL 같은 origin 중계), B3(숨긴 팀스페이스), B7(표 상한), B12(재전송 속도), pending 파일 URL

let h: Harness;
let ws: string;
let choi: Session; // 생산관리 멤버 (edit)
let park: Session; // 생산관리 소유자
let worker: ReturnType<typeof createJobRunner>;
const P = '/code/ports/5280/';

beforeAll(async () => {
  h = await startHarness({ storage: true });
  ws = h.workspaceId;
  [choi, park] = (await Promise.all(['choi.jiwon', 'park.minsu'].map((u) => login(h, u)))) as [
    Session,
    Session,
  ];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

const internal = () => new URL(h.config.LIBRO_S3_ENDPOINT).origin;
/** base path 중계 경로 → 내부 스토리지 주소 (serve-proxied의 {base}s3 중계가 하는 일) */
const toInternal = (u: string) => `${internal()}${u.slice(`${P}s3`.length)}`;

describe('QA B4 스토리지 URL은 같은 origin의 {base}s3 중계 경로', () => {
  it('QA-B4 base path로 온 요청: 업로드 PUT URL과 raw 302 Location이 {base}s3/<bucket>/<key>?<서명>, 서명은 내부 주소 기준 그대로 유효', async () => {
    const pid = await pageId(h, '불량 유형');
    const c = client(h, choi.token);
    const prep = await c('POST', `${P}api/v1/files/uploads`, {
      pageId: pid,
      name: 'a.txt',
      size: 3,
      mime: 'text/plain',
    });
    expect(prep.status).toBe(201);
    const up: string = prep.body.upload.url;
    expect(up.startsWith(`${P}s3/${h.config.LIBRO_S3_BUCKET}/`)).toBe(true);
    expect(up).toMatch(/X-Amz-Signature=/);
    const put = await fetch(toInternal(up), {
      method: 'PUT',
      headers: prep.body.upload.headers,
      body: 'abc',
    });
    expect(put.status).toBe(200);
    const id = prep.body.file.id;
    // 처리 전(pending): 올린 사람만 URL, 다른 사람은 409
    expect((await park.api('GET', `/files/${id}/url`)).status).toBe(409);
    expect((await choi.api('GET', `/files/${id}/url`)).status).toBe(200);
    expect((await choi.api('POST', `/files/${id}/complete`)).status).toBe(200);
    await worker.runner.runBatch(50);
    const u = await c('GET', `${P}api/v1/files/${id}/url?disposition=attachment`);
    const raw = await client(h)('GET', u.body.url);
    expect(raw.status).toBe(302);
    const loc = String(raw.headers.location);
    expect(loc.startsWith(`${P}s3/${h.config.LIBRO_S3_BUCKET}/`)).toBe(true);
    const got = await fetch(toInternal(loc));
    expect(got.status).toBe(200);
    expect(await got.text()).toBe('abc');
    // base path 없이 온 요청은 내부 주소 그대로 (직접 접속 개발·테스트)
    const direct = await choi.api('GET', `/files/${id}/url?disposition=attachment`);
    const r2 = await client(h)('GET', String(direct.body.url).replace(/^\/api\/v1/, ''));
    expect(String(r2.headers.location).startsWith(internal())).toBe(true);
    expect((await park.api('GET', `/files/${id}/url`)).status).toBe(200); // 처리 뒤에는 볼 수 있는 사람 누구나
  });
});

describe('QA B3 숨긴 팀스페이스', () => {
  it('QA-B3 bootstrap은 숨긴 팀스페이스도 hidden:true로 준다', async () => {
    const t = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '영업'`)).rows[0].id;
    expect(
      (await choi.api('PUT', '/me/sidebar', { teamspaceOrder: [], hiddenTeamspaces: [t] })).status,
    ).toBe(200);
    const b = await choi.api('GET', '/bootstrap');
    const item = b.body.teamspaces.find((x: { id: string }) => x.id === t);
    expect(item).toMatchObject({ hidden: true });
    expect(b.body.teamspaces.filter((x: { hidden: boolean }) => !x.hidden).length).toBeGreaterThan(
      0,
    );
  });
});

describe('QA B7 표 상한', () => {
  it('QA-B7 표 50열 × 500행을 넘는 부분은 저장할 때 잘린다', async () => {
    const pid = (await park.api('POST', '/pages', { private: true, title: '큰 표' })).body.page.id;
    const cell = (t: string) => ({
      type: 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
    });
    const table = {
      type: 'table',
      content: Array.from({ length: 510 }, (_, r) => ({
        type: 'tableRow',
        content: Array.from({ length: 55 }, (_, c) => cell(`${r}-${c}`)),
      })),
    };
    const port = h.collab.internalServer.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port.port}/internal/docs/${pid}/commands`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'replace_content',
        actorId: park.userId,
        reason: 'import',
        payload: { contentJson: { type: 'doc', content: [table] } },
      }),
    });
    expect(res.status).toBe(200);
    const d = (
      await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [pid])
    ).rows[0].content_json;
    const t = d.content.find((n: { type: string }) => n.type === 'table');
    expect(t.content).toHaveLength(500);
    expect(t.content.every((r: { content: unknown[] }) => r.content.length === 50)).toBe(true);
  }, 60_000);
});

describe('QA B12 재전송 속도', () => {
  it('QA-B12 이벤트 1만 건 재전송이 3초 안에 끝난다 (페이지별 판정 캐시)', async () => {
    const pages = (
      await h.conn.pool.query(
        `SELECT id FROM pages WHERE workspace_id = $1 AND deleted_at IS NULL LIMIT 20`,
        [ws],
      )
    ).rows.map((r) => r.id);
    const { rows } = await h.conn.pool.query(
      `SELECT seq FROM workspace_event_counters WHERE workspace_id = $1`,
      [ws],
    );
    const start = Number(rows[0].seq);
    await h.conn.pool.query(
      `INSERT INTO events (workspace_id, seq, type, page_ids, user_ids, data)
       SELECT $1, $2::bigint + g, 'page.updated', ARRAY[($3::uuid[])[1 + g % 20]], '{}', jsonb_build_object('pageId', ($3::uuid[])[1 + g % 20], 'changes', jsonb_build_object('title', 'x'))
         FROM generate_series(1, 10000) g`,
      [ws, start, pages],
    );
    await h.conn.pool.query(
      `UPDATE workspace_event_counters SET seq = $2 WHERE workspace_id = $1`,
      [ws, start + 10000],
    );
    const t0 = Date.now();
    const rt = await connectRt(h, park, { cursor: String(start) });
    await rt.waitFor((f) => f.t === 'ready', 30_000);
    const ms = Date.now() - t0;
    const n = rt.events().length;
    rt.close();
    console.log(`QA-B12 replay 10000 events: ${ms}ms, delivered ${n}`);
    expect(n).toBeGreaterThan(0);
    expect(ms).toBeLessThan(3000);
  }, 60_000);
});

void uuidv7;
