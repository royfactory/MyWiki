import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  client,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let choi: Session; // 생산관리 edit
let kang: Session; // 생산관리 view (공개 비멤버)
let han: Session; // 생산관리 비멤버이지만 IT
let worker: ReturnType<typeof createJobRunner>;

beforeAll(async () => {
  h = await startHarness({ storage: true });
  const s = await Promise.all(['choi.jiwon', 'kang.dongwook', 'han.yuna'].map((u) => login(h, u)));
  [choi, kang, han] = s as [Session, Session, Session];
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

const origin = () => new URL(h.config.LIBRO_S3_ENDPOINT);

/** 업로드 준비 → 서명 URL로 PUT → complete */
async function upload(
  s: Session,
  pid: string,
  name: string,
  mime: string,
  body: Buffer,
  complete = true,
) {
  const prep = await s.api('POST', '/files/uploads', {
    pageId: pid,
    name,
    size: body.length,
    mime,
  });
  if (prep.status !== 201) throw new Error(`prepare ${prep.status} ${JSON.stringify(prep.body)}`);
  const put = await fetch(prep.body.upload.url, {
    method: 'PUT',
    headers: prep.body.upload.headers,
    body: new Uint8Array(body),
  });
  if (!put.ok) throw new Error(`put ${put.status}`);
  if (!complete) return prep.body.file;
  const done = await s.api('POST', `/files/${prep.body.file.id}/complete`);
  if (done.status !== 200) throw new Error(`complete ${done.status}`);
  return done.body;
}

/** 서명 raw 경로를 실제로 따라가 본다 (API inject → 302 → S3) */
async function follow(url: string) {
  const r = await client(h)('GET', url.replace(/^\/api\/v1/, ''));
  if (r.status !== 302)
    return { status: r.status, headers: r.headers, body: null as Buffer | null };
  const loc = String(r.headers.location);
  expect(new URL(loc).host).toBe(origin().host);
  const s3 = await fetch(loc);
  return {
    status: s3.status,
    headers: Object.fromEntries(s3.headers),
    body: Buffer.from(await s3.arrayBuffer()),
  };
}

const jpegWithExif = () =>
  sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 200, g: 50, b: 50 } } })
    .jpeg()
    .withExif({ IFD0: { Copyright: '세아 GPS 테스트', Artist: 'tester' } })
    .toBuffer();

describe('FILE-01·02 업로드·처리', () => {
  it('FILE-01 서명 URL로 올리고 완료하면 worker가 형식을 확인하고 EXIF를 지우고 400/1200 썸네일을 만든다', async () => {
    const pid = await pageId(h, '불량 유형');
    const img = await jpegWithExif();
    expect((await sharp(img).metadata()).exif).toBeDefined();
    const f = await upload(choi, pid, '불량 사진.jpg', 'image/jpeg', img);
    expect(f.status).toBe('pending');
    await worker.runner.runBatch();
    const url = await choi.api('GET', `/files/${f.id}/url`);
    expect(url.status).toBe(200);
    expect(url.body.url).toMatch(
      /^\/api\/v1\/files\/.+\/raw\?variant=original&disposition=inline&exp=\d+&sig=/,
    );
    const orig = await follow(url.body.url);
    expect(orig.status).toBe(200);
    expect(orig.headers['content-type']).toBe('image/jpeg');
    expect((await sharp(orig.body!).metadata()).exif).toBeUndefined();
    const t = await choi.api('GET', `/files/${f.id}/url?variant=thumb400`);
    const thumb = await follow(t.body.url);
    expect((await sharp(thumb.body!).metadata()).width).toBe(400);
    const row = (
      await h.conn.pool.query(
        'SELECT status, width, height, detected_mime, thumb_keys FROM files WHERE id = $1',
        [f.id],
      )
    ).rows[0];
    expect(row).toMatchObject({
      status: 'ready',
      width: 1600,
      height: 900,
      detected_mime: 'image/jpeg',
    });
    expect(Object.keys(row.thumb_keys).sort()).toEqual(['1200', '400']);
    const ev = (
      await h.conn.pool.query(
        `SELECT data FROM events WHERE type = 'job.completed' AND $1 = ANY(user_ids) ORDER BY seq DESC LIMIT 1`,
        [choi.userId],
      )
    ).rows[0];
    expect(ev.data).toMatchObject({ kind: 'file.process', fileId: f.id, status: 'ready' });
  });
  it('FILE-01 이미지라고 했는데 내용이 다르면 rejected, 이후 URL은 404', async () => {
    const pid = await pageId(h, '불량 유형');
    const f = await upload(
      choi,
      pid,
      'fake.png',
      'image/png',
      Buffer.from('<html>not an image</html>'),
    );
    await worker.runner.runBatch();
    expect(
      (await h.conn.pool.query('SELECT status FROM files WHERE id = $1', [f.id])).rows[0].status,
    ).toBe('rejected');
    expect((await choi.api('GET', `/files/${f.id}/url`)).status).toBe(404);
  });
  it('FILE-01 크기 상한(413), 받지 않는 이미지 형식(415), 업로드 전 complete(409), 남의 파일 complete(404), 보기 권한자 업로드(403)', async () => {
    const pid = await pageId(h, '불량 유형');
    const big = await choi.api('POST', '/files/uploads', {
      pageId: pid,
      name: 'big.bin',
      size: 101 * 1024 * 1024,
      mime: 'application/octet-stream',
    });
    expect(big.status).toBe(413);
    expect(big.body.error).toMatchObject({
      code: 'FILE_TOO_LARGE',
      details: { maxBytes: 100 * 1024 * 1024 },
    });
    expect(
      (
        await choi.api('POST', '/files/uploads', {
          pageId: pid,
          name: 'a.bmp',
          size: 10,
          mime: 'image/bmp',
        })
      ).status,
    ).toBe(415);
    const prep = await choi.api('POST', '/files/uploads', {
      pageId: pid,
      name: 'later.txt',
      size: 3,
      mime: 'text/plain',
    });
    expect((await choi.api('POST', `/files/${prep.body.file.id}/complete`)).body.error.code).toBe(
      'FILE_UPLOAD_INCOMPLETE',
    );
    expect((await kang.api('POST', `/files/${prep.body.file.id}/complete`)).status).toBe(404);
    expect(
      (
        await kang.api('POST', '/files/uploads', {
          pageId: pid,
          name: 'x.txt',
          size: 3,
          mime: 'text/plain',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await choi.api('POST', '/files/uploads', {
          pageId: pid,
          name: '../etc',
          size: 3,
          mime: 'text/plain',
        })
      ).status,
    ).toBe(400);
  });
});

describe('FILE-03 파일 접근', () => {
  it('FILE-03 첨부 페이지를 볼 수 있는 사람만 URL을 받고, 이미지 외에는 attachment로 내려준다', async () => {
    const pid = await pageId(h, '불량 유형');
    const f = await upload(
      choi,
      pid,
      '보고서.exe',
      'application/x-msdownload',
      Buffer.from('MZ fake binary'),
    );
    await worker.runner.runBatch();
    const viewer = await kang.api('GET', `/files/${f.id}/url`);
    expect(viewer.status).toBe(200);
    const got = await follow(viewer.body.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-disposition']).toMatch(/^attachment;/);
    expect(got.body!.toString()).toBe('MZ fake binary');
    // IT 보안 페이지에 붙은 파일은 비멤버에게 404
    const secret = await upload(
      han,
      await pageId(h, '보안 정책'),
      'plan.txt',
      'text/plain',
      Buffer.from('abc'),
    );
    expect((await kang.api('GET', `/files/${secret.id}/url`)).status).toBe(404);
    expect((await han.api('GET', `/files/${secret.id}/url`)).status).toBe(200);
  });
  it('FILE-03 서명이 틀리거나 만료되면 404, 다른 variant로 바꿔 쓸 수 없다', async () => {
    const pid = await pageId(h, '불량 유형');
    const f = await upload(choi, pid, 'note.txt', 'text/plain', Buffer.from('hello'));
    await worker.runner.runBatch();
    const { url } = (await choi.api('GET', `/files/${f.id}/url`)).body;
    expect((await follow(url)).status).toBe(200);
    expect((await follow(url.replace(/sig=.{4}/, 'sig=AAAA'))).status).toBe(404);
    expect((await follow(url.replace('variant=original', 'variant=thumb400'))).status).toBe(404);
    const past = url.replace(/exp=\d+/, `exp=${Math.floor(Date.now() / 1000) - 10}`);
    expect((await follow(past)).status).toBe(404);
    // base path가 붙은 요청이면 URL에도 붙는다
    const proxied = await client(h, choi.token)('GET', `/code/ports/5280/api/v1/files/${f.id}/url`);
    expect(proxied.body.url.startsWith('/code/ports/5280/api/v1/files/')).toBe(true);
  });
});

describe('AUTH-04 프로필·아바타', () => {
  it('AUTH-04 언어·시간대만 바꾼다 (잘못된 시간대·이름 변경은 400)', async () => {
    const r = await kang.api('PATCH', '/me', { locale: 'en', timezone: 'America/New_York' });
    expect(r.body).toMatchObject({ locale: 'en', timezone: 'America/New_York', name: '강동욱' });
    expect((await kang.api('PATCH', '/me', { timezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await kang.api('PATCH', '/me', { name: '바꿈' })).status).toBe(400);
    expect((await kang.api('PATCH', '/me', { locale: null })).body.locale).toBeNull();
  });
  it('AUTH-04 아바타는 JPG/PNG/WebP 5MB 이하, 정사각형 32/72/192px로 만들고 서명 URL로 준다', async () => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 0, g: 100, b: 200 } },
    })
      .png()
      .toBuffer();
    const put = await client(h, kang.token, { 'content-type': 'image/png' })(
      'PUT',
      '/me/avatar',
      png,
    );
    expect(put.status).toBe(200);
    expect(put.body.avatarUrl).toMatch(/^\/api\/v1\/users\/.+\/avatar\?size=192&v=1&exp=\d+&sig=/);
    const img = await follow(put.body.avatarUrl);
    const meta = await sharp(img.body!).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 192, 192]);
    // UserRef에도 같은 형식으로 나온다
    const page = await kang.api('POST', '/pages', { private: true, title: '아바타 확인' });
    expect(page.body.page.createdBy.avatarUrl).toMatch(/\/avatar\?size=192&v=1/);
    const gif = await client(h, kang.token, { 'content-type': 'image/gif' })(
      'PUT',
      '/me/avatar',
      Buffer.from('GIF89a'),
    );
    expect(gif.status).toBe(415);
    const lie = await client(h, kang.token, { 'content-type': 'image/png' })(
      'PUT',
      '/me/avatar',
      Buffer.from('not png'),
    );
    expect(lie.status).toBe(415);
    const huge = await client(h, kang.token, { 'content-type': 'image/png' })(
      'PUT',
      '/me/avatar',
      Buffer.alloc(5 * 1024 * 1024 + 10),
    );
    expect(huge.status).toBe(413);
    const del = await kang.api('DELETE', '/me/avatar');
    expect(del.body.avatarUrl).toBeNull();
    // 이전 버전 URL은 더는 열리지 않는다
    expect((await follow(put.body.avatarUrl)).status).toBe(404);
  });
});
