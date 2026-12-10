import JSZip from 'jszip';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

// M5 보안 검토 수정 (H-1, L-2, L-4). M-1은 src/modules/io/convert/convert.test.ts

let h: Harness;
let worker: ReturnType<typeof createJobRunner>;
let kang: Session; // IT 보안 비멤버
let han: Session; // IT 보안 멤버
let secretFile: string;

const q = (text: string, params: unknown[] = []) => h.conn.pool.query(text, params);

beforeAll(async () => {
  h = await startHarness({ storage: true });
  kang = await login(h, 'kang.dongwook');
  han = await login(h, 'han.yuna');
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
  const hidden = await pageId(h, '보안 정책');
  secretFile = uuidv7();
  await q(
    `INSERT INTO files (id, workspace_id, page_id, uploader_id, storage_key, name, mime, size, status, detected_mime)
     VALUES ($1, $2, $3, $4, 'k-secret', '비밀.png', 'image/png', 1, 'ready', 'image/png')`,
    [secretFile, h.workspaceId, hidden, han.userId],
  );
}, 240_000);
afterAll(async () => {
  await worker?.convert.close();
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

async function upload(s: Session, kind: string, name: string, data: Buffer) {
  const r = await s.api('POST', '/imports/uploads', { kind, name, size: data.length });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const put = await fetch(r.body.upload.url, {
    method: 'PUT',
    headers: r.body.upload.headers,
    body: new Uint8Array(data),
  });
  expect(put.ok).toBe(true);
  return r.body.uploadId as string;
}
async function drain() {
  for (let i = 0; i < 20; i++) if ((await worker.runner.runBatch(50)) === 0) return;
}
async function runImport(s: Session, body: Record<string, unknown>) {
  const r = await s.api('POST', '/imports', body);
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  await drain();
  return (await s.api('GET', `/imports/${r.body.id}`)).body;
}
async function zipOf(files: Record<string, string>) {
  const z = new JSZip();
  for (const [p, d] of Object.entries(files)) z.file(p, d);
  return Buffer.from(await z.generateAsync({ type: 'uint8array' }));
}

describe('M5 보안 H-1 가져오기로 남의 fileId 끼워 넣기', () => {
  it('H-1 Confluence HTML의 data-type·data-file-id 마커로 넣은 남의 파일은 첨부되지 않고 본문에도 없다', async () => {
    const forged = `<figure data-type="image" data-file-id="${secretFile}"></figure>
      <div data-type="file" data-file-id="${secretFile}" data-name="비밀.png"></div>`;
    const zip = await zipOf({
      'S/index.html': `<html><body><ul><li><a href="P_1.html">문서</a></li></ul></body></html>`,
      'S/P_1.html': `<html><head><title>S : 문서</title></head><body><div id="main-content">${forged}<p>본문</p></div></body></html>`,
    });
    const job = await runImport(kang, {
      kind: 'confluence',
      uploadId: await upload(kang, 'confluence', 'S.zip', zip),
      target: { private: true },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const ids = (
      await q('SELECT id FROM pages WHERE owner_user_id = $1 AND title = $2', [kang.userId, '문서'])
    ).rows.map((r) => r.id);
    expect(ids.length).toBe(1);
    expect((await q('SELECT 1 FROM page_attachments WHERE page_id = $1', [ids[0]])).rowCount).toBe(
      0,
    );
    const c = (await q('SELECT content_json FROM page_documents WHERE page_id = $1', [ids[0]]))
      .rows[0];
    expect(JSON.stringify(c.content_json)).not.toContain(secretFile);
    expect((await kang.api('GET', `/files/${secretFile}/url`)).status).toBe(404);
  });

  it('H-1 기존 페이지로 가져오기(collab 명령)도 이번 업로드 파일만 허용', async () => {
    const pid = (await kang.api('POST', '/pages', { private: true, title: '대상' })).body.page.id;
    const md = Buffer.from(`# 제목\n\n본문 [링크](https://example.com)\n`);
    const job = await runImport(kang, {
      kind: 'markdown',
      uploadId: await upload(kang, 'markdown', 'a.md', md),
      target: { pageId: pid, mode: 'append' },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect((await q('SELECT 1 FROM page_attachments WHERE page_id = $1', [pid])).rowCount).toBe(0);
  });
});

describe('M5 보안 L-2·L-4', () => {
  it('L-4 다시 시도도 감사 로그 · L-2 다운로드 URL은 5분, 루트 페이지 page.export를 다시 확인', async () => {
    const bad = await runImport(kang, {
      kind: 'confluence',
      uploadId: await upload(kang, 'confluence', 'b.zip', await zipOf({ 'a.html': '<p>x</p>' })),
      target: { private: true },
    });
    expect(bad.status).toBe('failed');
    expect((await kang.api('POST', `/imports/${bad.id}/retry`)).status).toBe(202);
    const a = (
      await q(
        `SELECT data FROM audit_logs WHERE action = 'page.imported' AND data->>'jobId' = $1`,
        [bad.id],
      )
    ).rows;
    expect(a.some((r) => r.data.retry === true)).toBe(true);
    await drain();
    // 내보내기: 공유받은 페이지를 내보낸 뒤 공유가 풀리면 다운로드 404
    const owner = await login(h, 'choi.jiwon');
    const pid = (await owner.api('POST', '/pages', { private: true, title: '공유 내보내기' })).body
      .page.id;
    const g = await owner.api('POST', `/pages/${pid}/grants`, {
      subjectType: 'user',
      subjectId: kang.userId,
      role: 'view',
    });
    expect(g.status).toBe(200);
    const ex = await kang.api('POST', '/exports', {
      kind: 'markdown',
      pageId: pid,
      options: { includeChildren: false },
    });
    expect(ex.status, JSON.stringify(ex.body)).toBe(202);
    await drain();
    const d = await kang.api('GET', `/exports/${ex.body.id}/download`);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(new Date(d.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(300_000);
    const grantId = (
      await q('SELECT id FROM page_grants WHERE page_id = $1 AND subject_id = $2', [
        pid,
        kang.userId,
      ])
    ).rows[0].id;
    expect((await owner.api('DELETE', `/pages/${pid}/grants/${grantId}`)).status).toBe(200);
    expect((await kang.api('GET', `/exports/${ex.body.id}/download`)).status).toBe(404);
  });
});

describe('IO-04 내보낸 사람의 언어', () => {
  it('IO-04 Markdown 내보내기: 제목 없는 페이지는 내보낸 사람의 언어(en → Untitled)', async () => {
    const en = await login(h, 'oh.sungmin');
    await en.api('PATCH', '/me', { locale: 'en' });
    const pid = (await en.api('POST', '/pages', { private: true })).body.page.id;
    const ex = await en.api('POST', '/exports', {
      kind: 'markdown',
      pageId: pid,
      options: { includeChildren: false },
    });
    expect(ex.status, JSON.stringify(ex.body)).toBe(202);
    await drain();
    const job = (await en.api('GET', `/exports/${ex.body.id}`)).body;
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const d = await en.api('GET', `/exports/${ex.body.id}/download`);
    const text = Buffer.from(await (await fetch(d.body.url)).arrayBuffer()).toString('utf8');
    expect(text).toContain('# Untitled');
    await en.api('PATCH', '/me', { locale: 'ko' });
  });
});
