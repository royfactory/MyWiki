import {
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  uniq,
  type Session,
} from '../support/api';
import { stored, textOf, types, walk } from '../support/editor';
import { expect, psql, test } from '../support/fixtures';
import { openDoc, until } from '../support/realtime';
import { confluenceZip, docx, mdZipCp949, unzipNames, unzipText } from '../support/samples';
import { appendBlocks } from '../support/ydoc';

// M5: IO-01~06
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let s: Session; // 서지후
let viewer: Session; // 권나리(보기)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  s = await loginApi('seo.jihoo');
  viewer = await loginApi('kwon.nari');
  ts = await createTeamspace(s, {
    name: `QA IO ${uniq()}`,
    visibility: 'open',
    nonmemberRole: 'view',
  });
});
test.afterAll(async () => {
  await s?.dispose();
  await viewer?.dispose();
});

async function runImport(
  sess: Session,
  kind: string,
  name: string,
  buf: Buffer,
  target: Record<string, unknown>,
) {
  const u = await sess.call('POST', '/imports/uploads', { kind, name, size: buf.length });
  if (u.status >= 300) return { status: u.status, body: u.body } as any;
  const put = await fetch(new URL(u.body.upload.url, BASE_URL), {
    method: 'PUT',
    headers: u.body.upload.headers,
    body: new Uint8Array(buf),
  });
  expect(put.status).toBeLessThan(300);
  const j = await sess.call('POST', '/imports', { kind, uploadId: u.body.uploadId, target });
  return j;
}
async function waitJob(sess: Session, path: string, timeout = 120_000) {
  let job: any;
  await until(
    async () => {
      job = (await sess.call('GET', path)).body;
      return ['done', 'failed', 'canceled'].includes(job.status);
    },
    timeout,
    path,
  );
  return job;
}

test.describe('IO-01~03 가져오기', () => {
  test('IO-01 Markdown zip(한글 CP949 이름): 폴더 → 트리, 상대 링크 → 페이지 링크, 이미지 업로드, GFM, 프런트매터 title, IO-06 정화', async () => {
    test.setTimeout(180_000);
    const root = await createPage(s, { teamspaceId: ts.id }, `MD가져오기 ${uniq()}`);
    const j = await runImport(s, 'markdown', '내보낸문서.zip', await mdZipCp949(), {
      parentId: root.id,
    });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    const job = await waitJob(s, `/imports/${j.body.id ?? j.body.job?.id}`);
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    test.info().annotations.push({
      type: 'note',
      description: `report ${JSON.stringify(job.report).slice(0, 300)}`,
    });
    const all = JSON.stringify(
      (await s.call('GET', `/teamspaces/${ts.id}/tree?parentId=${root.id}`)).body,
    );
    expect(all).toMatch(/회의록|안내/);
    const ids: string[] = job.createdPageIds;
    const pages = await Promise.all(
      ids.map(async (id) => ({ id, meta: (await s.call('GET', `/pages/${id}`)).body })),
    );
    const meet = pages.find((p) => p.meta.title === '프런트매터 제목');
    expect(meet, pages.map((p) => p.meta.title).join(',')).toBeTruthy();
    const doc = await stored(s, meet!.id);
    const t = types(doc);
    expect(t).toEqual(expect.arrayContaining(['heading', 'taskList', 'table']));
    const js = JSON.stringify(doc);
    expect(js).toMatch(/"strike"|"type":"s"/);
    const guide = pages.find((p) => p.meta.title === '안내 문서' || /안내/.test(p.meta.title))!;
    expect(js).toContain(guide.id); // 상대 링크 → 페이지 링크
    let img = 0;
    walk(doc, (n) => n.type === 'image' && n.attrs?.fileId && img++);
    expect(img).toBe(1);
    const gjs = JSON.stringify(await stored(s, guide.id));
    // 원시 HTML은 실행 가능한 노드가 아니라 글자로만 남고, 위험 URL은 링크가 되지 않는다
    expect(gjs).not.toMatch(/"href":"javascript:/i);
    expect(
      types(await stored(s, guide.id)).every((t) => ['heading', 'paragraph'].includes(t)),
    ).toBe(true);
  });

  test('IO-01 대상 위치에 편집 이상 필요', async () => {
    const root = await createPage(s, { teamspaceId: ts.id }, `권한없음 ${uniq()}`);
    const j = await runImport(viewer, 'markdown', 'a.md', Buffer.from('# x'), {
      parentId: root.id,
    });
    expect(j.status).toBeGreaterThanOrEqual(400);
  });

  test('IO-02 docx: 제목·목록·표·서식·링크 → 블록, 변환 못 한 요소(각주) 목록, 50MB 한도', async () => {
    test.setTimeout(150_000);
    const j = await runImport(s, 'docx', '보고서.docx', await docx(), { teamspaceId: ts.id });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    const job = await waitJob(s, `/imports/${j.body.id ?? j.body.job?.id}`);
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const doc = await stored(s, job.rootPageId ?? job.createdPageIds[0]);
    const js = JSON.stringify(doc);
    expect(types(doc)).toEqual(expect.arrayContaining(['heading', 'table']));
    expect(types(doc).some((t) => t === 'bulletList' || t === 'orderedList')).toBe(true);
    for (const m of ['bold', 'italic', 'underline', 'link']) expect(js, m).toContain(`"${m}"`);
    expect(js).toContain('https://www.sae-a.com');
    expect(JSON.stringify(job.report.warnings)).toContain('docx_footnote');
    const big = await s.call('POST', '/imports/uploads', {
      kind: 'docx',
      name: 'big.docx',
      size: 50 * 1024 * 1024 + 1,
    });
    expect(big.status).toBeGreaterThanOrEqual(400);
  });

  test('IO-03 Confluence zip: 트리·첨부·내부 링크, 정보·주의 → 콜아웃, 코드, 목차, 나머지 매크로·권한 안내', async () => {
    test.setTimeout(150_000);
    const j = await runImport(s, 'confluence', 'QA-space.zip', await confluenceZip(), {
      teamspaceId: ts.id,
    });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    const job = await waitJob(s, `/imports/${j.body.id ?? j.body.job?.id}`);
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const metas = await Promise.all(
      (job.createdPageIds as string[]).map(async (id) => ({
        id,
        m: (await s.call('GET', `/pages/${id}`)).body,
      })),
    );
    const home = metas.find((x) => x.m.title === '홈')!;
    const child = metas.find((x) => x.m.title === '하위 문서')!;
    expect(child.m.parentId).toBe(home.id);
    const doc = await stored(s, home.id);
    const js = JSON.stringify(doc);
    expect(types(doc)).toEqual(expect.arrayContaining(['callout', 'codeBlock', 'toc']));
    expect(js).toContain(child.id);
    let img = 0;
    walk(doc, (n) => n.type === 'image' && img++);
    expect(img).toBe(1);
    const w = JSON.stringify(job.report.warnings);
    expect(w).toContain('confluence_macro');
    expect(w).toContain('confluence_permissions');
    expect(js).not.toContain('바닥');
  });
});

test.describe('IO-04·05 내보내기 · IO-06', () => {
  let root: { id: string; title: string };
  test.beforeAll(async () => {
    root = await createPage(s, { teamspaceId: ts.id }, `내보내기 ${uniq()}`);
    const kid = await createPage(s, { parentId: root.id }, '보이는 하위');
    const hidden = await createPage(s, { parentId: root.id }, '숨은 하위');
    await s.call('PUT', `/pages/${hidden.id}/inherit`, { inherit: false });
    // 상속을 끊으면 현재 부여(비멤버 보기 포함)가 복사되므로, 만든 사람 외 직접 부여를 지워 권나리가 못 보게 한다
    const acc = (await s.call('GET', `/pages/${hidden.id}/access`)).body.entries as any[];
    for (const e of acc)
      if (
        e.source.type === 'direct' &&
        e.subject.id !== psql(`SELECT id FROM users WHERE email='${email('seo.jihoo')}'`)
      )
        await s.call('DELETE', `/pages/${hidden.id}/grants/${e.source.grantId}`);
    expect((await viewer.call('GET', `/pages/${hidden.id}`)).status).toBe(404);
    const d = await openDoc(s, root.id);
    appendBlocks(d.doc, [
      { type: 'heading', level: 1, parts: ['내보낼 제목'] },
      { type: 'paragraph', parts: ['본문 문단 ', { mention: { kind: 'page', id: kid.id } }] },
    ]);
    await until(
      async () => textOf(await stored(s, root.id)).includes('본문 문단'),
      10_000,
      'saved',
    );
    d.destroy();
  });
  async function exportJob(sess: Session, body: Record<string, unknown>) {
    const r = await sess.call('POST', '/exports', body);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const job = await waitJob(sess, `/exports/${r.body.id ?? r.body.job?.id}`, 180_000);
    expect(job.status, JSON.stringify(job.error)).toBe('done');
    const dl = (await sess.call('GET', `/exports/${job.id}/download`)).body;
    const ttl = new Date(job.expiresAt).getTime() - Date.now();
    const buf = Buffer.from(await (await fetch(new URL(dl.url, BASE_URL))).arrayBuffer());
    return { job, buf, ttl };
  }

  test('IO-04 페이지 하나 → .md, 하위 포함 → .zip(폴더·상대 링크), 볼 수 없는 하위는 빠짐, 감사 로그 · IO-06 24시간 링크·완료 알림', async () => {
    test.setTimeout(240_000);
    const one = await exportJob(s, { kind: 'markdown', pageId: root.id });
    expect(one.job.fileName).toMatch(/\.md$/);
    expect(one.buf.toString('utf8')).toContain('# 내보낼 제목');
    expect(one.ttl).toBeGreaterThan(23 * 3600_000);
    expect(one.ttl).toBeLessThanOrEqual(24 * 3600_000 + 60_000);
    // 보기 권한자(권나리) 하위 포함 → 숨은 하위 빠짐
    const z = await exportJob(viewer, {
      kind: 'markdown',
      pageId: root.id,
      options: { includeChildren: true },
    });
    expect(z.job.fileName).toMatch(/\.zip$/);
    const names = await unzipNames(z.buf);
    expect(names.join('|')).toContain('보이는 하위');
    expect(names.join('|')).not.toContain('숨은 하위');
    const mdName = names.find((n) => n.endsWith('.md') && !n.includes('보이는'))!;
    // 내부 링크는 상대 경로(URL 인코딩)
    const md = await unzipText(z.buf, mdName);
    const link = /\]\(([^)]+\.md)\)/.exec(md)?.[1] ?? '';
    expect(link).not.toMatch(/^(https?:|\/)/);
    expect(names).toContain(
      `${mdName.replace(/\.md$/, '')}/${decodeURIComponent(link).split('/').pop()}`,
    );
    await until(
      async () =>
        ((await viewer.call('GET', '/notifications?limit=50')).body.items as any[]).some(
          (n) => n.type === 'job_done',
        ),
      15_000,
      'job_done',
    );
    const admin = await loginApi('admin');
    expect(JSON.stringify((await admin.call('GET', '/admin/audit-logs?limit=100')).body)).toMatch(
      /export/,
    );
    await admin.dispose();
  });

  test('IO-05 PDF: %PDF, 쪽 수, A4/Letter·가로, Pretendard 포함', async () => {
    test.setTimeout(300_000);
    const a4 = await exportJob(s, {
      kind: 'pdf',
      pageId: root.id,
      options: { paper: 'A4', orientation: 'portrait' },
    });
    expect(a4.buf.subarray(0, 4).toString()).toBe('%PDF');
    const pages = (a4.buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(1);
    expect(a4.job.pageCount).toBe(pages);
    expect(a4.buf.toString('latin1')).toMatch(/Pretendard/);
    const box = (b: Buffer) => {
      const m = /MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(
        b.toString('latin1'),
      );
      return m ? [Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2])] : null;
    };
    const a4b = box(a4.buf);
    test
      .info()
      .annotations.push({ type: 'note', description: `A4 MediaBox ${JSON.stringify(a4b)}` });
    expect(a4b).not.toBeNull();
    expect(Math.abs(a4b![0]! - 595) < 3 && Math.abs(a4b![1]! - 842) < 3).toBe(true);
    const lt = await exportJob(s, {
      kind: 'pdf',
      pageId: root.id,
      options: { paper: 'Letter', orientation: 'landscape' },
    });
    const ltb = box(lt.buf);
    test.info().annotations.push({
      type: 'note',
      description: `Letter 가로 MediaBox ${JSON.stringify(ltb)}`,
    });
    expect(Math.abs(ltb![0]! - 792) < 3 && Math.abs(ltb![1]! - 612) < 3).toBe(true);
    test
      .info()
      .annotations.push({ type: 'metric', description: `PDF A4 ${a4.buf.length}B ${pages}쪽` });
  });

  test('IO-06 사용자당 동시 작업 3개, 권한 없는 페이지 내보내기는 404', async () => {
    const outsider = await loginApi('choi.jiwon');
    const closed = await createTeamspace(s, { name: `닫힌IO ${uniq()}`, visibility: 'closed' });
    const p = await createPage(s, { teamspaceId: closed.id }, '비공개');
    expect((await outsider.call('POST', '/exports', { kind: 'pdf', pageId: p.id })).status).toBe(
      404,
    );
    const codes: number[] = [];
    for (let i = 0; i < 5; i++)
      codes.push(
        (
          await s.call('POST', '/exports', {
            kind: 'pdf',
            pageId: root.id,
            options: { includeChildren: true },
          })
        ).status,
      );
    test.info().annotations.push({ type: 'note', description: `연속 5건 상태 ${codes.join(',')}` });
    expect(codes.slice(0, 3).every((c) => c < 300)).toBe(true);
    expect(codes.slice(3).some((c) => c === 429 || c === 409)).toBe(true);
    await outsider.dispose();
    void uid;
  });
});
