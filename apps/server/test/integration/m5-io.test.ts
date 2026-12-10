import JSZip from 'jszip';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IO_LIMITS } from '@libro/shared';
import { CollabCommandClient } from '../../src/collab/command-client.js';
import { createLogger } from '../../src/common/infra/logger.js';
import { readZip } from '../../src/modules/io/zip.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';
import { pdfPageTexts } from './pdf-text.js';
import { encodeCp949, rawZip } from './zip-raw.js';

// M5 가져오기·내보내기 (IO-01~06): 실제 PG·Redis·S3(SeaweedFS)·collab·worker(Playwright Chromium)

let h: Harness;
let worker: ReturnType<typeof createJobRunner>;
let admin: Session;
let kang: Session; // 영업 (경영지원 비멤버 → 공개 팀스페이스 보기만, IT 보안 볼 수 없음)
let han: Session; // IT 보안 멤버
let png: Buffer;

beforeAll(async () => {
  h = await startHarness({ storage: true });
  [admin, kang, han] = (await Promise.all(
    ['admin', 'kang.dongwook', 'han.yuna'].map((u) => login(h, u)),
  )) as [Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', process.env.LIBRO_TEST_LOG ?? 'silent'),
  });
  png = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 0, g: 119, b: 200 } },
  })
    .png()
    .toBuffer();
}, 240_000);
afterAll(async () => {
  await worker?.convert.close();
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

/** 원본 올리기: 준비 → 서명 URL로 PUT */
async function upload(s: Session, kind: string, name: string, data: Buffer | string) {
  const body = Buffer.from(data);
  const r = await s.api('POST', '/imports/uploads', { kind, name, size: body.length });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const put = await fetch(r.body.upload.url, {
    method: 'PUT',
    headers: r.body.upload.headers,
    body,
  });
  expect(put.ok).toBe(true);
  return r.body.uploadId as string;
}

/** worker를 끝날 때까지 (file.process 포함) */
async function drain() {
  for (let i = 0; i < 20; i++) if ((await worker.runner.runBatch(50)) === 0) return;
}

async function runImport(s: Session, body: Record<string, unknown>) {
  const r = await s.api('POST', '/imports', body);
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  expect(r.body.status).toBe('queued');
  await drain();
  const j = await s.api('GET', `/imports/${r.body.id}`);
  expect(j.status).toBe(200);
  return j.body;
}

async function runExport(s: Session, body: Record<string, unknown>) {
  const r = await s.api('POST', '/exports', body);
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  await drain();
  const j = await s.api('GET', `/exports/${r.body.id}`);
  expect(j.status).toBe(200);
  return j.body;
}

async function download(s: Session, id: string): Promise<Buffer> {
  const d = await s.api('GET', `/exports/${id}/download`);
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const res = await fetch(d.body.url);
  expect(res.ok).toBe(true);
  return Buffer.from(await res.arrayBuffer());
}

/** 트리 (부모 → 자식 제목, sort_key 순) */
async function childrenTitles(parent: string): Promise<string[]> {
  const { rows } = await h.conn.pool.query(
    `SELECT title FROM pages WHERE parent_id = $1 AND deleted_at IS NULL ORDER BY sort_key COLLATE "C"`,
    [parent],
  );
  return rows.map((r) => r.title);
}
async function content(pid: string): Promise<any> {
  const { rows } = await h.conn.pool.query(
    'SELECT content_json FROM page_documents WHERE page_id = $1',
    [pid],
  );
  return rows[0].content_json;
}
const blockTypes = (doc: any) => (doc.content ?? []).map((n: any) => n.type);

async function zipOf(files: Record<string, string | Buffer>) {
  const z = new JSZip();
  for (const [p, d] of Object.entries(files)) z.file(p, d);
  return Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
}

// ── 최소 OOXML docx (docx 패키지 없이) ───────────────────────
async function sampleDocx(image: Buffer) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ns = `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`;
  const para = (inner: string, ppr = '') =>
    `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${inner}</w:p>`;
  const run = (t: string, rpr = '') =>
    `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${ns}><w:body>
${para(run('분기 보고서'), '<w:pStyle w:val="Heading1"/>')}
${para(run('굵게', '<w:b/>') + run(' ') + run('기울임', '<w:i/>') + run(' ') + run('밑줄', '<w:u w:val="single"/>') + `<w:r><w:footnoteReference w:id="1"/></w:r>`)}
${para(`<w:hyperlink r:id="rIdLink"><w:r><w:t>세아상역</w:t></w:r></w:hyperlink>`)}
${para(run('항목 하나'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')}
${para(run('항목 둘'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')}
<w:tbl><w:tr><w:tc>${para(run('셀 A'))}</w:tc><w:tc>${para(run('셀 B'))}</w:tc></w:tr></w:tbl>
${para(`<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="285750"/><wp:docPr id="1" name="그림 1" descr="로고"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`)}
${para(`<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent>${para(run('도형 글'))}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback/></mc:AlternateContent></w:r>`)}
<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>
</w:body></w:document>`;
  return zipOf({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>
<Relationship Id="rIdNum" Type="${R}/numbering" Target="numbering.xml"/>
<Relationship Id="rIdFoot" Type="${R}/footnotes" Target="footnotes.xml"/>
<Relationship Id="rIdHdr" Type="${R}/header" Target="header1.xml"/>
<Relationship Id="rIdImg" Type="${R}/image" Target="media/image1.png"/>
<Relationship Id="rIdLink" Type="${R}/hyperlink" Target="https://www.sae-a.com" TargetMode="External"/>
</Relationships>`,
    'word/document.xml': doc,
    'word/styles.xml': `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    'word/numbering.xml': `<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/footnotes.xml': `<?xml version="1.0" encoding="UTF-8"?><w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p/></w:footnote><w:footnote w:id="1">${para(run('각주 내용'))}</w:footnote></w:footnotes>`,
    'word/header1.xml': `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="${W}">${para(run('머리글 글'))}</w:hdr>`,
    'word/media/image1.png': image,
  });
}

describe('IO-01 Markdown 가져오기', () => {
  it('IO-01 .zip 폴더 구조 → 페이지 트리, 상대 링크 → 페이지 링크, 상대 이미지 → 업로드, 첨부 → 파일 블록', async () => {
    const zip = await zipOf({
      'docs/guide.md': [
        '---',
        'title: 가이드',
        'author: x',
        '---',
        '본문 [A 문서](sub/a.md) 와 [바깥](https://www.sae-a.com)',
        '',
        '![그림](img/p.png)',
        '',
        '| 열1 | 열2 |',
        '| --- | --- |',
        '| ~~가~~ | 나 |',
        '',
        '- [ ] 할 일',
        '- [x] 끝',
        '',
        '[명세](files/spec.pdf) · [없는 파일](nope.md)',
      ].join('\n'),
      'docs/sub.md': '폴더 소개 글',
      'docs/sub/a.md':
        '# A 문서\n\n[가이드로](../guide.md)\n\n![바깥 그림](https://example.com/x.png)',
      'docs/img/p.png': png,
      'docs/files/spec.pdf': '%PDF-1.4 test',
    });
    const uploadId = await upload(admin, 'markdown', 'docs.zip', zip);
    const job = await runImport(admin, { kind: 'markdown', uploadId, target: { private: true } });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.progress).toBe(100);
    expect(job.report.pageCount).toBe(4);
    expect(job.report.fileCount).toBe(2);
    const root = job.rootPageId as string;
    const titles = (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [root])).rows;
    expect(titles[0].title).toBe('docs');
    expect(await childrenTitles(root)).toEqual(['가이드', 'sub']);
    const guide = await pageId(h, '가이드');
    const sub = (
      await h.conn.pool.query(`SELECT id FROM pages WHERE parent_id = $1 AND title = 'sub'`, [root])
    ).rows[0].id;
    expect(await childrenTitles(sub)).toEqual(['A 문서']);
    const a = (await h.conn.pool.query(`SELECT id FROM pages WHERE parent_id = $1`, [sub])).rows[0]
      .id;
    // 상대 링크 → /p/<id>, 프런트매터는 본문에 없다
    const g = await content(guide);
    const gs = JSON.stringify(g);
    expect(gs).toContain(`/p/${a}`);
    expect(gs).not.toContain('author');
    expect(blockTypes(g)).toEqual(expect.arrayContaining(['image', 'table', 'taskList', 'file']));
    expect(gs).toContain('"strike"');
    expect(JSON.stringify(await content(a))).toContain(`/p/${guide}`);
    expect(JSON.stringify(await content(sub))).toContain('폴더 소개 글');
    // 이미지는 files에 올라가고(처리 후 ready) 그 페이지에 붙는다
    const img = g.content.find((n: any) => n.type === 'image');
    const f = (
      await h.conn.pool.query('SELECT page_id, status, uploader_id FROM files WHERE id = $1', [
        img.attrs.fileId,
      ])
    ).rows[0];
    expect(f).toMatchObject({ page_id: guide, status: 'ready', uploader_id: admin.userId });
    const codes = job.report.warnings.map((w: any) => w.code);
    expect(codes).toEqual(expect.arrayContaining(['external_image', 'missing_target']));
    // 트리 이벤트 (page.created) + 완료 이벤트·알림 (본인)
    const ev = await h.conn.pool.query(
      `SELECT type, data FROM events WHERE type IN ('page.created', 'job.completed', 'notification.created') AND (data->>'jobId' = $1 OR data->'page'->>'id' = ANY($2) OR data->'notification'->'data'->>'jobId' = $1)`,
      [job.id, job.createdPageIds],
    );
    expect(ev.rows.filter((e) => e.type === 'page.created')).toHaveLength(4);
    expect(ev.rows.some((e) => e.type === 'job.completed')).toBe(true);
    const n = await admin.api('GET', '/notifications');
    expect(
      n.body.items.some(
        (x: any) => x.type === 'job_done' && x.data.jobId === job.id && x.data.jobStatus === 'done',
      ),
    ).toBe(true);
    // 감사 로그
    const au = await h.conn.pool.query(
      `SELECT 1 FROM audit_logs WHERE action = 'page.imported' AND data->>'jobId' = $1`,
      [job.id],
    );
    expect(au.rows).toHaveLength(1);
  });

  it('IO-01 .md 하나 → 기존 페이지에 덧붙이기: before_import 버전을 남기고 collab으로 넣는다', async () => {
    const p = await admin.api('POST', '/pages', { private: true, title: '기존 문서' });
    const pid = p.body.page.id;
    const c = new CollabCommandClient({
      baseUrl: h.config.LIBRO_COLLAB_INTERNAL_URL,
      token: h.config.LIBRO_INTERNAL_TOKEN,
    });
    await c.send(pid, {
      type: 'replace_content',
      payload: {
        contentJson: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '원래 내용' }] }],
        },
      },
      actorId: admin.userId,
      reason: 'template',
    });
    const uploadId = await upload(
      admin,
      'markdown',
      'note.md',
      '# 제목은 무시\n\n덧붙인 문단 **굵게**',
    );
    const job = await runImport(admin, {
      kind: 'markdown',
      uploadId,
      target: { pageId: pid, mode: 'append' },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.rootPageId).toBe(pid);
    const s = JSON.stringify(await content(pid));
    expect(s).toContain('원래 내용');
    expect(s).toContain('덧붙인 문단');
    const v = await h.conn.pool.query(
      `SELECT reason, content_json FROM page_versions WHERE page_id = $1 AND reason = 'before_import'`,
      [pid],
    );
    expect(v.rows).toHaveLength(1);
    expect(JSON.stringify(v.rows[0].content_json)).not.toContain('덧붙인 문단');
  });

  it('IO-01 대상 위치는 편집 이상: 볼 수 없는 위치 404, 볼 수만 있으면 403', async () => {
    const uploadId = await upload(kang, 'markdown', 'a.md', '글');
    const hidden = await pageId(h, '보안 정책');
    const viewOnly = await pageId(h, '회사 규정');
    const r1 = await kang.api('POST', '/imports', {
      kind: 'markdown',
      uploadId,
      target: { parentId: hidden },
    });
    expect(r1.status).toBe(404);
    const r2 = await kang.api('POST', '/imports', {
      kind: 'markdown',
      uploadId,
      target: { pageId: viewOnly, mode: 'append' },
    });
    expect(r2.status).toBe(403);
    // 남의 uploadId는 404
    const r3 = await han.api('POST', '/imports', {
      kind: 'markdown',
      uploadId,
      target: { private: true },
    });
    expect(r3.status).toBe(404);
  });

  it('IO-01 zip slip(../) 항목은 거부하고 페이지를 만들지 않는다', async () => {
    const z = new JSZip();
    z.file('ok.md', '정상');
    z.file('../evil.md', '바깥');
    const buf = Buffer.from(await z.generateAsync({ type: 'uint8array' }));
    expect(buf.toString('latin1')).toContain('../evil.md');
    const before = (await h.conn.pool.query('SELECT count(*)::int n FROM pages')).rows[0].n;
    const uploadId = await upload(admin, 'markdown', 'evil.zip', buf);
    const job = await runImport(admin, { kind: 'markdown', uploadId, target: { private: true } });
    expect(job.status).toBe('failed');
    expect(job.error.code).toBe('IO_ZIP_UNSAFE');
    expect(job.createdPageIds).toEqual([]);
    expect((await h.conn.pool.query('SELECT count(*)::int n FROM pages')).rows[0].n).toBe(before);
    const n = await admin.api('GET', '/notifications');
    expect(
      n.body.items.some((x: any) => x.data.jobId === job.id && x.data.jobStatus === 'failed'),
    ).toBe(true);
  });

  it('IO-01 크기·개수 제한: 업로드 상한 413, 풀린 크기·항목 수 상한은 거부', async () => {
    const big = await admin.api('POST', '/imports/uploads', {
      kind: 'markdown',
      name: 'big.zip',
      size: IO_LIMITS.markdownMaxBytes + 1,
    });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('FILE_TOO_LARGE');
    const bad = await admin.api('POST', '/imports/uploads', {
      kind: 'docx',
      name: 'x.pdf',
      size: 10,
    });
    expect(bad.status).toBe(415);
    // zip bomb: 압축은 작아도 풀린 크기를 센다
    const bomb = await zipOf({ 'a.md': 'a'.repeat(2_000_000) });
    expect(bomb.length).toBeLessThan(100_000);
    await expect(readZip(bomb, { maxEntries: 10, maxTotalBytes: 1_000_000 })).rejects.toMatchObject(
      { code: 'IO_TOO_LARGE' },
    );
    const many = await zipOf(
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.md`, 'x'])),
    );
    await expect(readZip(many, { maxEntries: 10, maxTotalBytes: 1_000_000 })).rejects.toMatchObject(
      { code: 'IO_TOO_MANY_FILES' },
    );
  });
});

describe('IO-01·03 Windows zip (CP949 파일 이름)', () => {
  const cp = (s: string) => encodeCp949(s);

  it('IO-01 UTF-8 플래그 없는 CP949 이름 → 한글 폴더·파일 트리, 링크·이미지 치환도 디코드된 이름 기준', async () => {
    const zip = rawZip([
      { name: cp('회의록/'), data: '' },
      {
        name: cp('회의록/주간 회의.md'),
        data: '# 주간 회의\n\n[다음 회의](%EB%8B%A4%EC%9D%8C%20%ED%9A%8C%EC%9D%98.md)\n\n![도식](그림/구성도.png)',
      },
      { name: cp('회의록/다음 회의.md'), data: '[돌아가기](<주간 회의.md>)' },
      { name: cp('회의록/그림/구성도.png'), data: png },
    ]);
    // 진짜로 UTF-8이 아닌 이름 바이트 (CP949)
    expect(zip.includes(Buffer.from('회의록', 'utf8'))).toBe(false);
    expect(zip.includes(cp('회의록'))).toBe(true);
    const job = await runImport(admin, {
      kind: 'markdown',
      uploadId: await upload(admin, 'markdown', 'win.zip', zip),
      target: { private: true },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const root = job.rootPageId;
    expect(
      (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [root])).rows[0].title,
    ).toBe('회의록');
    expect(await childrenTitles(root)).toEqual(['다음 회의', '주간 회의']);
    const ids = Object.fromEntries(
      (
        await h.conn.pool.query('SELECT id, title FROM pages WHERE parent_id = $1', [root])
      ).rows.map((r) => [r.title, r.id]),
    );
    const weekly = await content(ids['주간 회의']);
    expect(JSON.stringify(weekly)).toContain(`/p/${ids['다음 회의']}`);
    expect(blockTypes(weekly)).toContain('image');
    expect(JSON.stringify(await content(ids['다음 회의']))).toContain(`/p/${ids['주간 회의']}`);
    expect(job.report.warnings.find((w: any) => w.code === 'missing_target')).toBeUndefined();
  });

  it('IO-03 Confluence zip의 CP949 이름 (index·페이지·첨부)', async () => {
    const zip = rawZip([
      {
        name: cp('개발/index.html'),
        data: '<ul><li><a href="홈.html">홈</a><ul><li><a href="설계.html">설계</a></li></ul></li></ul>',
      },
      {
        name: cp('개발/홈.html'),
        data: '<title>개발 : 홈</title><div id="main-content"><p><a href="설계.html">설계 문서</a></p></div>',
      },
      {
        name: cp('개발/설계.html'),
        data: '<title>개발 : 설계</title><div id="main-content"><p><img src="첨부/도면.png"></p></div>',
      },
      { name: cp('개발/첨부/도면.png'), data: png },
    ]);
    const job = await runImport(admin, {
      kind: 'confluence',
      uploadId: await upload(admin, 'confluence', 'conf.zip', zip),
      target: { private: true },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.report.pageCount).toBe(2);
    const home = job.rootPageId;
    expect(await childrenTitles(home)).toEqual(['설계']);
    const design = (await h.conn.pool.query('SELECT id FROM pages WHERE parent_id = $1', [home]))
      .rows[0].id;
    expect(JSON.stringify(await content(home))).toContain(`/p/${design}`);
    expect(blockTypes(await content(design))).toContain('image');
  });

  it('IO-01 UTF-8 플래그가 있으면 UTF-8, 플래그 없이도 올바른 UTF-8 바이트면 UTF-8로 읽는다 (CP949 이름의 ../는 거부)', async () => {
    const files = await readZip(
      rawZip([
        { name: Buffer.from('문서/가.md', 'utf8'), data: 'a' },
        { name: cp('문서/나.md'), data: 'b' },
      ]),
      { maxEntries: 10, maxTotalBytes: 1000 },
    );
    expect([...files.keys()].sort()).toEqual(['문서/가.md', '문서/나.md']);
    const flagged = await zipOf({ '문서/다.md': 'c' });
    expect([...(await readZip(flagged, { maxEntries: 10, maxTotalBytes: 1000 })).keys()]).toEqual([
      '문서/다.md',
    ]);
    await expect(
      readZip(rawZip([{ name: cp('../밖.md'), data: 'x' }]), {
        maxEntries: 10,
        maxTotalBytes: 1000,
      }),
    ).rejects.toMatchObject({ code: 'IO_ZIP_UNSAFE' });
    await expect(
      readZip(rawZip([{ name: cp('문서\\..\\..\\밖.md'), data: 'x' }]), {
        maxEntries: 10,
        maxTotalBytes: 1000,
      }),
    ).rejects.toMatchObject({ code: 'IO_ZIP_UNSAFE' });
  });
});

describe('IO-02 Word 가져오기', () => {
  it('IO-02 제목·목록·표·굵게/기울임/밑줄·링크·이미지 → 블록, 도형·머리글·각주는 보고', async () => {
    const uploadId = await upload(admin, 'docx', '분기 보고서.docx', await sampleDocx(png));
    const job = await runImport(admin, { kind: 'docx', uploadId, target: { private: true } });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const pid = job.rootPageId;
    expect(
      (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [pid])).rows[0].title,
    ).toBe('분기 보고서');
    const doc = await content(pid);
    const types = blockTypes(doc);
    expect(types).toEqual(expect.arrayContaining(['heading', 'bulletList', 'table', 'image']));
    expect(doc.content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    const s = JSON.stringify(doc);
    for (const m of ['"bold"', '"italic"', '"underline"', 'https://www.sae-a.com'])
      expect(s).toContain(m);
    const codes = job.report.warnings.map((w: any) => w.code);
    expect(codes).toEqual(
      expect.arrayContaining(['docx_shape', 'docx_header_footer', 'docx_footnote']),
    );
    expect(job.report.fileCount).toBe(1);
  });

  it('IO-02 파일 하나 최대 50MB', async () => {
    const r = await admin.api('POST', '/imports/uploads', {
      kind: 'docx',
      name: 'a.docx',
      size: 50 * 1024 * 1024 + 1,
    });
    expect(r.status).toBe(413);
    expect(r.body.error.details.maxBytes).toBe(50 * 1024 * 1024);
  });
});

describe('IO-03 Confluence 가져오기', () => {
  it('IO-03 index 계층 → 페이지 트리, 첨부·내부 링크, 매크로 변환, 권한 미반영 안내', async () => {
    const page = (title: string, body: string) =>
      `<html><head><title>개발 : ${title}</title></head><body><div id="main-header"><div id="breadcrumb-section"><ol id="breadcrumbs"><li>개발</li></ol></div><h1 id="title-heading"><span id="title-text"> 개발 : ${title} </span></h1></div><div id="content"><div class="page-metadata">작성자 홍길동</div><div id="main-content" class="wiki-content group">${body}</div>`;
    const zip = await zipOf({
      'DEV/index.html': `<html><body><div class="pageSection"><h2>Available Pages:</h2><ul><li><a href="Home_1.html">Home</a><ul><li><a href="Child_2.html">하위 문서</a></li></ul></li></ul></div></body></html>`,
      'DEV/Home_1.html':
        page('Home', '<p>홈 본문 <a href="Child_2.html">하위로</a></p>') + '</div></body></html>',
      'DEV/Child_2.html':
        page(
          '하위 문서',
          `<div class="toc-macro rbtoc1"><ul><li>a</li></ul></div>
           <h2>개요</h2>
           <div class="confluence-information-macro confluence-information-macro-information"><span class="aui-icon confluence-information-macro-icon"></span><div class="confluence-information-macro-body"><p>정보 패널</p></div></div>
           <div class="confluence-information-macro confluence-information-macro-warning"><div class="confluence-information-macro-body"><p>경고 패널</p></div></div>
           <div class="code panel pdl"><div class="codeContent panelContent pdl"><pre class="syntaxhighlighter-pre" data-syntaxhighlighter-params="brush: sql; gutter: false">SELECT 1;</pre></div></div>
           <p><span class="status-macro aui-lozenge">진행 중</span> <a href="Home_1.html">홈</a></p>
           <p><span class="confluence-embedded-file-wrapper"><img class="confluence-embedded-image" src="attachments/2/3.png" alt="도식"></span></p>`,
        ) +
        `</div><div class="pageSection group"><div class="pageSectionHeader"><h2 id="attachments" class="pageSectionTitle">Attachments:</h2></div><div class="greybox" align="left"><img src="images/icons/bullet_blue.gif" height="8" width="8" alt=""/><a href="attachments/2/4.pdf">명세.pdf</a> (application/pdf)<br/></div></div></div></body></html>`,
      'DEV/attachments/2/3.png': png,
      'DEV/attachments/2/4.pdf': '%PDF-1.4 x',
      'DEV/images/icons/bullet_blue.gif': 'GIF89a',
    });
    const uploadId = await upload(admin, 'confluence', 'DEV.zip', zip);
    const job = await runImport(admin, { kind: 'confluence', uploadId, target: { private: true } });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.report.pageCount).toBe(2);
    const home = job.rootPageId;
    expect(
      (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [home])).rows[0].title,
    ).toBe('Home');
    expect(await childrenTitles(home)).toEqual(['하위 문서']);
    const child = (await h.conn.pool.query('SELECT id FROM pages WHERE parent_id = $1', [home]))
      .rows[0].id;
    expect(JSON.stringify(await content(home))).toContain(`/p/${child}`);
    const doc = await content(child);
    const types = blockTypes(doc);
    expect(types.slice(0, 5)).toEqual(['toc', 'heading', 'callout', 'callout', 'codeBlock']);
    expect(doc.content[4].attrs.language).toBe('sql');
    expect(types).toEqual(expect.arrayContaining(['image', 'file']));
    const s = JSON.stringify(doc);
    expect(s).toContain(`/p/${home}`);
    expect(s).toContain('진행 중');
    expect(s).not.toMatch(/홍길동|Attachments:/);
    const w = Object.fromEntries(job.report.warnings.map((x: any) => [x.code, x]));
    expect(w.confluence_permissions).toBeDefined();
    expect(w.confluence_macro.details).toContain('status');
  });

  it('IO-06 실패하면 원인을 남기고 다시 시도할 수 있다 (index.html 없음)', async () => {
    const uploadId = await upload(
      admin,
      'confluence',
      'broken.zip',
      await zipOf({ 'a.html': '<p>x</p>' }),
    );
    const job = await runImport(admin, { kind: 'confluence', uploadId, target: { private: true } });
    expect(job.status).toBe('failed');
    expect(job.error.code).toBe('IO_INVALID_FILE');
    expect(job.retryable).toBe(true);
    const r = await admin.api('POST', `/imports/${job.id}/retry`);
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('queued');
    await drain();
    const again = await admin.api('GET', `/imports/${job.id}`);
    expect(again.body.status).toBe('failed');
    // 남의 작업은 404
    expect((await kang.api('GET', `/imports/${job.id}`)).status).toBe(404);
    expect((await kang.api('POST', `/imports/${job.id}/retry`)).status).toBe(404);
    // 끝난 작업은 다시 시도 불가
    const ok = await runImport(admin, {
      kind: 'markdown',
      uploadId: await upload(admin, 'markdown', 'z.md', 'z'),
      target: { private: true },
    });
    expect((await admin.api('POST', `/imports/${ok.id}/retry`)).status).toBe(409);
  });
});

describe('IO-04 Markdown 내보내기', () => {
  it('IO-04 하위 포함 → zip(폴더 구조, 상대 링크, 첨부 선택), 볼 수 없는 하위는 빠지고 감사 로그에 남는다', async () => {
    const root = await pageId(h, '회사 규정');
    const kids = (
      await h.conn.pool.query(
        `SELECT id, title FROM pages WHERE parent_id = $1 ORDER BY sort_key COLLATE "C"`,
        [root],
      )
    ).rows;
    expect(kids.length).toBeGreaterThanOrEqual(2);
    const secret = kids[kids.length - 1];
    // 숨길 하위: 상속 끊기 (kang은 볼 수 없게 된다)
    const inh = await admin.api('PUT', `/pages/${secret.id}/inherit`, { inherit: false });
    expect(inh.status, JSON.stringify(inh.body)).toBe(200);
    // 끌 때 복사된 부여 중 나(admin) 말고는 지운다
    const { rows: grants } = await h.conn.pool.query(
      `SELECT id FROM page_grants WHERE page_id = $1 AND NOT (subject_type = 'user' AND subject_id = $2)`,
      [secret.id, admin.userId],
    );
    for (const g of grants)
      expect((await admin.api('DELETE', `/pages/${secret.id}/grants/${g.id}`)).status).toBe(200);
    expect((await kang.api('GET', `/pages/${secret.id}`)).status).toBe(404);
    const visibleKid = kids[0];
    // 보이는 하위로 가는 링크를 루트에 넣는다
    const c = new CollabCommandClient({
      baseUrl: h.config.LIBRO_COLLAB_INTERNAL_URL,
      token: h.config.LIBRO_INTERNAL_TOKEN,
    });
    await c.send(root, {
      type: 'append_blocks',
      payload: {
        blocks: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: '근태 보기',
                marks: [{ type: 'link', attrs: { href: `/p/${visibleKid.id}` } }],
              },
            ],
          },
        ],
      },
      actorId: admin.userId,
      reason: 'template',
    });
    const job = await runExport(kang, {
      kind: 'markdown',
      pageId: root,
      options: { includeChildren: true },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.fileName).toBe('회사 규정.zip');
    expect(job.pageCount).toBe(kids.length);
    const zip = await JSZip.loadAsync(await download(kang, job.id));
    const names = Object.keys(zip.files)
      .filter((n) => !zip.files[n]!.dir)
      .sort();
    expect(names).toContain('회사 규정.md');
    expect(names).toContain(`회사 규정/${visibleKid.title}.md`);
    expect(names.some((n) => n.includes(secret.title))).toBe(false);
    const md = await zip.file('회사 규정.md')!.async('string');
    expect(md).toContain(
      `(${encodeURIComponent('회사 규정')}/${encodeURIComponent(visibleKid.title)}.md)`,
    );
    // 감사 로그
    const au = await h.conn.pool.query(
      `SELECT actor_id, target_id FROM audit_logs WHERE action = 'page.exported' AND data->>'jobId' = $1`,
      [job.id],
    );
    expect(au.rows[0]).toMatchObject({ actor_id: kang.userId, target_id: root });
    // 다운로드는 만든 사람만
    expect((await han.api('GET', `/exports/${job.id}/download`)).status).toBe(404);
    expect((await han.api('GET', `/exports/${job.id}`)).status).toBe(404);
    await admin.api('PUT', `/pages/${secret.id}/inherit`, { inherit: true });
  });

  it('IO-04 페이지 하나 → .md, 첨부 포함이면 zip 안 attachments/', async () => {
    // IO-01에서 가져온 '가이드' (이미지·첨부 있음)
    const guide = await pageId(h, '가이드');
    const one = await runExport(admin, { kind: 'markdown', pageId: guide });
    expect(one.status).toBe('done');
    expect(one.fileName).toBe('가이드.md');
    const text = (await download(admin, one.id)).toString('utf8');
    expect(text.startsWith('# 가이드\n')).toBe(true);
    expect(text).toContain('| 열1 | 열2 |');
    const withFiles = await runExport(admin, {
      kind: 'markdown',
      pageId: guide,
      options: { includeAttachments: true },
    });
    expect(withFiles.fileName).toBe('가이드.zip');
    const zip = await JSZip.loadAsync(await download(admin, withFiles.id));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir);
    expect(names.filter((n) => n.startsWith('attachments/'))).toHaveLength(2);
    const md = await zip.file('가이드.md')!.async('string');
    expect(md).toMatch(/!\[[^\]]*\]\(attachments\/[0-9a-f-]+\/p\.png\)/);
  });

  it('IO-04 볼 수 없는 페이지는 내보낼 수 없다 (404), 읽기 직전에 권한을 잃으면 실패', async () => {
    const hidden = await pageId(h, '보안 정책');
    expect((await kang.api('POST', '/exports', { kind: 'markdown', pageId: hidden })).status).toBe(
      404,
    );
    const p = await han.api('POST', '/pages', { private: true, title: '곧 사라질 문서' });
    const r = await han.api('POST', '/exports', { kind: 'pdf', pageId: p.body.page.id });
    expect(r.status).toBe(202);
    await han.api('DELETE', `/pages/${p.body.page.id}`);
    await drain();
    const j = await han.api('GET', `/exports/${r.body.id}`);
    expect(j.body.status).toBe('failed');
    expect(j.body.error.code).toBe('IO_PAGE_UNAVAILABLE');
  });
});

describe('IO-05 PDF 내보내기', () => {
  it('IO-05 PDF: 제목·머리글(워드마크·문서 제목)·바닥글(내보낸 사람·쪽 번호), 토글 펼침, 이미지 포함, 하위 포함', async () => {
    const guide = await pageId(h, '가이드');
    const parent = (await h.conn.pool.query('SELECT parent_id FROM pages WHERE id = $1', [guide]))
      .rows[0].parent_id;
    // 토글을 가이드에 덧붙인다
    const c = new CollabCommandClient({
      baseUrl: h.config.LIBRO_COLLAB_INTERNAL_URL,
      token: h.config.LIBRO_INTERNAL_TOKEN,
    });
    await c.send(guide, {
      type: 'append_blocks',
      payload: {
        blocks: [
          {
            type: 'details',
            content: [
              { type: 'detailsSummary', content: [{ type: 'text', text: '토글 요약' }] },
              {
                type: 'detailsContent',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: '접힌 내용도 인쇄' }] },
                ],
              },
            ],
          },
        ],
      },
      actorId: admin.userId,
      reason: 'template',
    });
    const job = await runExport(admin, {
      kind: 'pdf',
      pageId: parent,
      options: { includeChildren: true, paper: 'A4', orientation: 'landscape', scale: 0.9 },
    });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    expect(job.fileName).toBe('docs.pdf');
    expect(job.pageCount).toBe(4);
    const pdf = await download(admin, job.id);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pages = pdfPageTexts(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(4);
    expect(pages[0]).toContain('docs');
    expect(pages[0]).toContain('SAE-A Libro');
    expect(pages[0]).toContain('세아리브로 · 김세아 ·');
    expect(pages[0]).toMatch(new RegExp(`1\\s*/\\s*${pages.length}`));
    const all = pages.join('\n');
    expect(all).toContain('가이드');
    expect(all).toContain('접힌 내용도 인쇄');
    // 이미지가 들어 있다 (XObject Image)
    expect(pdf.toString('latin1')).toMatch(/\/Subtype\s*\/Image/);
    // 가로 A4 (842 × 595pt)
    expect(pdf.toString('latin1')).toMatch(/\/MediaBox\s*\[0 0 84[12](\.\d+)? 59[45](\.\d+)?\]/);
  }, 60_000);
});

describe('IO-05 PDF 선택 글꼴 (06 §3.1)', () => {
  /** PDF에 내장된 글꼴 이름 (BaseFont·FontDescriptor FontName, 부분 집합 접두사 `ABCDEF+` 제외) */
  const fontNames = (pdf: Buffer) =>
    [
      ...pdf
        .toString('latin1')
        .matchAll(/\/(?:BaseFont|FontName)\s*\/(?:[A-Z]{6}\+)?([^\s/\]>]+)/g),
    ].map((m) => m[1]!);
  const page = async (
    title: string,
    blocks: Array<{ type: string; [k: string]: unknown }>,
    font?: 'serif' | 'mono',
  ) => {
    const p = await han.api('POST', '/pages', { private: true, title });
    const id = p.body.page.id as string;
    if (font) expect((await han.api('PATCH', `/pages/${id}`, { font })).status).toBe(200);
    await new CollabCommandClient({
      baseUrl: h.config.LIBRO_COLLAB_INTERNAL_URL,
      token: h.config.LIBRO_INTERNAL_TOKEN,
    }).send(id, {
      type: 'append_blocks',
      payload: { blocks },
      actorId: han.userId,
      reason: 'template',
    });
    return id;
  };
  const pdfOf = async (pid: string) => {
    const job = await runExport(han, { kind: 'pdf', pageId: pid });
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    return download(han, job.id);
  };

  it('IO-05 코드 블록·인라인 코드는 D2Coding, 명조 페이지는 마루 부리를 내장한다 (기본 페이지는 Pretendard만)', async () => {
    const code = await page('코드 페이지', [
      {
        type: 'codeBlock',
        attrs: { language: 'ts' },
        content: [{ type: 'text', text: 'const x = 1;' }],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'npm i', marks: [{ type: 'code' }] }] },
    ]);
    const codeFonts = fontNames(await pdfOf(code));
    expect(
      codeFonts.some((f) => /D2Coding/i.test(f)),
      codeFonts.join(','),
    ).toBe(true);
    expect(
      codeFonts.some((f) => /Pretendard/i.test(f)),
      codeFonts.join(','),
    ).toBe(true);
    expect(codeFonts.some((f) => /MaruBuri/i.test(f))).toBe(false);

    const serif = await page(
      '명조 페이지',
      [{ type: 'paragraph', content: [{ type: 'text', text: '부리 글꼴로 인쇄되는 본문' }] }],
      'serif',
    );
    const serifFonts = fontNames(await pdfOf(serif));
    expect(
      serifFonts.some((f) => /MaruBuri/i.test(f)),
      serifFonts.join(','),
    ).toBe(true);
    expect(serifFonts.some((f) => /D2Coding/i.test(f))).toBe(false);

    const mono = await page(
      '고정폭 페이지',
      [{ type: 'paragraph', content: [{ type: 'text', text: '고정폭 본문' }] }],
      'mono',
    );
    expect(fontNames(await pdfOf(mono)).some((f) => /D2Coding/i.test(f))).toBe(true);

    const plain = await page('기본 페이지', [
      { type: 'paragraph', content: [{ type: 'text', text: '기본 글꼴' }] },
    ]);
    const plainFonts = fontNames(await pdfOf(plain));
    expect(
      plainFonts.some((f) => /D2Coding|MaruBuri/i.test(f)),
      plainFonts.join(','),
    ).toBe(false);
  }, 120_000);
});

describe('IO-06 백그라운드 작업', () => {
  it('IO-06 사용자당 동시 작업 3개, 넘으면 429 JOB_LIMIT', async () => {
    const pid = await pageId(h, '바이어 목록');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await kang.api('POST', '/exports', { kind: 'markdown', pageId: pid });
      expect(r.status).toBe(202);
      ids.push(r.body.id);
    }
    const over = await kang.api('POST', '/exports', { kind: 'markdown', pageId: pid });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('JOB_LIMIT');
    const up = await upload(kang, 'markdown', 'k.md', 'x');
    expect(
      (
        await kang.api('POST', '/imports', {
          kind: 'markdown',
          uploadId: up,
          target: { private: true },
        })
      ).status,
    ).toBe(429);
    // 다른 사용자는 영향 없음
    expect((await han.api('POST', '/exports', { kind: 'markdown', pageId: pid })).status).toBe(202);
    await drain();
    const list = await kang.api('GET', '/exports?limit=5');
    expect(
      list.body.items.filter((x: any) => ids.includes(x.id)).every((x: any) => x.status === 'done'),
    ).toBe(true);
    expect((await kang.api('POST', '/exports', { kind: 'markdown', pageId: pid })).status).toBe(
      202,
    );
    await drain();
  });

  it('IO-06 진행률 이벤트(job.progress)와 결과 24시간 만료 정리', async () => {
    const job = await runExport(admin, { kind: 'markdown', pageId: await pageId(h, '가이드') });
    const prog = await h.conn.pool.query(
      `SELECT user_ids FROM events WHERE type = 'job.progress' AND data->>'jobId' = $1`,
      [job.id],
    );
    expect(prog.rows.length).toBeGreaterThan(0);
    expect(prog.rows.every((r) => r.user_ids.length === 1 && r.user_ids[0] === admin.userId)).toBe(
      true,
    );
    expect(new Date(job.expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    const { cleanupIoResults } = await import('../../src/jobs/io.js');
    const key = (
      await h.conn.pool.query('SELECT result_key FROM export_jobs WHERE id = $1', [job.id])
    ).rows[0].result_key;
    await h.conn.pool.query(
      `UPDATE export_jobs SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [job.id],
    );
    await cleanupIoResults({ db: h.conn.db, storage: h.storage, redis: h.conn.redis });
    expect(await h.storage.head(key)).toBeNull();
    expect((await admin.api('GET', `/exports/${job.id}/download`)).status).toBe(404);
    expect((await admin.api('GET', `/exports/${job.id}`)).body.expiresAt).toBeNull();
  });
});
