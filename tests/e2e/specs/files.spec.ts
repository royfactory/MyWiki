import {
  BASE_URL,
  createPage,
  createTeamspace,
  loginApi,
  uniq,
  type Session,
} from '../support/api';
import { body, openFresh, paste, stored, walk } from '../support/editor';
import { expect, test } from '../support/fixtures';
import { jpegWithGps, png, sharp } from '../support/images';
import { until } from '../support/realtime';

// FILE-01 · FILE-02 · FILE-03 (+ BLK-07 클립보드 이미지)
const HANDLE = 'kwon.nari';
let s: Session;
let outsider: Session; // 비공개 팀스페이스 밖
let ts: { id: string; name: string };
test.beforeAll(async () => {
  s = await loginApi(HANDLE);
  outsider = await loginApi('jung.hyejin');
  ts = await createTeamspace(s, { name: `QA 파일 ${uniq()}`, visibility: 'closed' });
});
test.afterAll(async () => {
  await s?.dispose();
  await outsider?.dispose();
});

/** 서명 URL 업로드 → 완료 → 처리 대기 */
async function upload(sess: Session, pageId: string, name: string, mime: string, buf: Buffer) {
  const r = await sess.call('POST', '/files/uploads', { pageId, name, size: buf.length, mime });
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  const url = new URL(r.body.upload.url, BASE_URL);
  const put = await fetch(url, {
    method: 'PUT',
    headers: r.body.upload.headers,
    body: new Uint8Array(buf),
  });
  expect(put.status, `PUT ${url.host}`).toBeLessThan(300);
  const done = await sess.call('POST', `/files/${r.body.file.id}/complete`);
  expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
  return { file: r.body.file, uploadUrl: url, complete: done.body };
}
async function waitReady(sess: Session, fileId: string, pageId: string, needThumbs = false) {
  let last: any = null;
  await until(
    async () => {
      const r = await sess.call('GET', `/files/${fileId}/url`);
      last = r;
      if (r.status !== 200) return false;
      if (!needThumbs) return true;
      const t = await sess.call('GET', `/files/${fileId}/url?variant=thumb400`);
      return t.status === 200;
    },
    30_000,
    `file ${fileId} ready (${pageId})`,
  );
  return last.body as { url: string; expiresAt: string };
}

test.describe('FILE-01 업로드', () => {
  test('FILE-01 서명된 URL로 스토리지에 직접 올리고, 완료 확인 후 연결된다', async () => {
    const p = await createPage(s, { teamspaceId: ts.id }, `업로드 ${uniq()}`);
    const buf = Buffer.from('hello libro file');
    const r = await s.call('POST', '/files/uploads', {
      pageId: p.id,
      name: 'note.txt',
      size: buf.length,
      mime: 'text/plain',
    });
    expect(r.body.file.status).toBe('pending');
    expect(r.body.upload.method).toBe('PUT');
    expect(r.body.upload.url).toMatch(/X-Amz-Signature=/);
    // (관찰) 완료 전에도 URL 발급 여부 — AC는 "완료 확인 후 블록에 연결"이므로 기록만 한다
    test.info().annotations.push({
      type: 'note',
      description: `완료 전 GET /files/:id/url → ${(await s.call('GET', `/files/${r.body.file.id}/url`)).status}`,
    });
    // 서명 없는 PUT은 거부
    const bare = new URL(r.body.upload.url, BASE_URL);
    bare.search = '';
    expect(
      (await fetch(bare, { method: 'PUT', body: new Uint8Array(buf) })).status,
    ).toBeGreaterThanOrEqual(400);
    await fetch(new URL(r.body.upload.url, BASE_URL), {
      method: 'PUT',
      headers: r.body.upload.headers,
      body: new Uint8Array(buf),
    });
    const done = await s.call('POST', `/files/${r.body.file.id}/complete`);
    expect(['pending', 'ready']).toContain(done.body.status); // 완료 후 형식 판별은 worker가 한다
    const u = await waitReady(s, r.body.file.id, p.id);
    expect(await (await fetch(new URL(u.url, BASE_URL))).text()).toBe('hello libro file');
  });

  test('FILE-01 기본 최대 100MB, 이미지 JPG/PNG/GIF/WebP/SVG(SVG는 래스터 변환 후 표시)', async () => {
    const p = await createPage(s, { teamspaceId: ts.id }, `제한 ${uniq()}`);
    const big = await s.call('POST', '/files/uploads', {
      pageId: p.id,
      name: 'big.bin',
      size: 100 * 1024 * 1024 + 1,
      mime: 'application/octet-stream',
    });
    expect(big.body.error?.code).toBe('FILE_TOO_LARGE');
    const ok = await s.call('POST', '/files/uploads', {
      pageId: p.id,
      name: 'max.bin',
      size: 100 * 1024 * 1024,
      mime: 'application/octet-stream',
    });
    expect(ok.status).toBeLessThan(300);
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#c33"/><script>alert(1)</script></svg>',
    );
    const up = await upload(s, p.id, 'pic.svg', 'image/svg+xml', svg);
    await waitReady(s, up.file.id, p.id, true);
    const thumb = (await s.call('GET', `/files/${up.file.id}/url?variant=thumb400`)).body.url;
    const tr = await fetch(new URL(thumb, BASE_URL));
    const tm = await sharp(Buffer.from(await tr.arrayBuffer())).metadata();
    expect(tm.format).not.toBe('svg');
    expect(tm.width).toBe(400);
    // SVG 원본은 inline으로 주지 않는다
    const orig = (await s.call('GET', `/files/${up.file.id}/url?disposition=inline`)).body.url;
    const or = await fetch(new URL(orig, BASE_URL), { redirect: 'follow' });
    expect(or.headers.get('content-disposition') ?? '').toMatch(/attachment/);
    for (const [name, mime, buf] of [
      [
        'a.gif',
        'image/gif',
        await sharp({ create: { width: 30, height: 30, channels: 3, background: '#0a0' } })
          .gif()
          .toBuffer(),
      ],
      [
        'a.webp',
        'image/webp',
        await sharp({ create: { width: 30, height: 30, channels: 3, background: '#00a' } })
          .webp()
          .toBuffer(),
      ],
      ['a.png', 'image/png', await png(30, 30)],
    ] as const) {
      const u = await upload(s, p.id, name, mime, buf);
      expect(u.complete.mime ?? mime).toBe(mime);
    }
  });

  test('FILE-01 이미지 블록: 파일 선택으로 올리면 진행률 후 이미지가 보이고, 업로드 취소도 된다', async ({
    page,
  }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `이미지블록 ${uniq()}`);
    const img = await png(1600, 900);
    // 업로드를 느리게 해서 진행률·취소를 본다(네트워크 지연만, 응답은 실제 스토리지)
    let delay = true;
    await page.route('**/s3/**', async (route) => {
      if (delay && route.request().method() === 'PUT')
        await new Promise((r) => setTimeout(r, 2500));
      await route.continue();
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.type('/image');
    await page
      .getByRole('listbox', { name: '블록 추가' })
      .getByRole('option', { name: /^이미지/ })
      .click();
    await (await chooser).setFiles({ name: 'cancel.png', mimeType: 'image/png', buffer: img });
    await expect(page.getByText(/올리는 중 \d+%/)).toBeVisible();
    await page.getByRole('button', { name: '업로드 취소' }).click();
    await expect(page.getByText(/올리는 중/)).toHaveCount(0);
    await expect(body(page).locator('img')).toHaveCount(0);
    delay = false;
    const chooser2 = page.waitForEvent('filechooser');
    await page.keyboard.type('/image');
    await page
      .getByRole('listbox', { name: '블록 추가' })
      .getByRole('option', { name: /^이미지/ })
      .click();
    await (await chooser2).setFiles({ name: 'ok.png', mimeType: 'image/png', buffer: img });
    const shown = body(page).locator('img');
    await expect(shown).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => shown.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 20_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => {
        let n = 0;
        walk(await stored(s, p.id), (x) => x.type === 'image' && x.attrs?.fileId && n++);
        return n;
      })
      .toBe(1);
  });

  test('FILE-01 드래그 앤 드롭·붙여넣기(BLK-07 클립보드 이미지)로 올린다', async ({ page }) => {
    const p = await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `끌어올리기 ${uniq()}`);
    const b64 = (await png(200, 120)).toString('base64');
    // 붙여넣기(클립보드 이미지)
    await body(page).evaluate((el, data) => {
      const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bin], 'clip.png', { type: 'image/png' }));
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, b64);
    await expect(body(page).locator('img')).toHaveCount(1, { timeout: 20_000 });
    // 드롭(파일)
    await body(page).evaluate((el, data) => {
      const bin = new TextEncoder().encode(data);
      const dt = new DataTransfer();
      dt.items.add(new File([bin], 'drop.txt', { type: 'text/plain' }));
      const r = el.getBoundingClientRect();
      for (const type of ['dragenter', 'dragover', 'drop'])
        el.dispatchEvent(
          new DragEvent(type, {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
            clientX: r.left + 20,
            clientY: r.bottom - 5,
          }),
        );
    }, 'dropped file');
    await expect(body(page).getByText('drop.txt')).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(
        async () => {
          const t: string[] = [];
          walk(
            await stored(s, p.id),
            (x) => (x.type === 'image' || x.type === 'file') && t.push(x.type),
          );
          return t.sort();
        },
        { timeout: 15_000 },
      )
      .toEqual(['file', 'image']);
    void paste;
  });
});

test.describe('FILE-02 이미지 블록', () => {
  test('FILE-02 썸네일 400/1200px 생성, EXIF 위치 정보 제거', async () => {
    const p = await createPage(s, { teamspaceId: ts.id }, `EXIF ${uniq()}`);
    const src = await jpegWithGps(1600, 900);
    expect((await sharp(src).metadata()).exif).toBeTruthy();
    const up = await upload(s, p.id, 'gps.jpg', 'image/jpeg', src);
    await waitReady(s, up.file.id, p.id, true);
    for (const [variant, w] of [
      ['thumb400', 400],
      ['thumb1200', 1200],
    ] as const) {
      const u = (await s.call('GET', `/files/${up.file.id}/url?variant=${variant}`)).body.url;
      const m = await sharp(
        Buffer.from(await (await fetch(new URL(u, BASE_URL))).arrayBuffer()),
      ).metadata();
      expect(m.width, variant).toBe(w);
      expect(m.exif, `${variant} exif`).toBeUndefined();
    }
    const o = (await s.call('GET', `/files/${up.file.id}/url`)).body.url;
    const om = await sharp(
      Buffer.from(await (await fetch(new URL(o, BASE_URL))).arrayBuffer()),
    ).metadata();
    const gps = om.exif
      ? om.exif.includes(Buffer.from('GPS')) || om.exif.toString('latin1').includes('126/1')
      : false;
    expect(gps, '원본에 GPS EXIF가 남아 있음').toBe(false);
  });

  test('FILE-02 너비 조절 핸들·정렬·캡션·라이트박스', async ({ page }) => {
    const pid = (await openFresh(page, s, HANDLE, { teamspaceId: ts.id }, `이미지UI ${uniq()}`)).id;
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.type('/image');
    await page
      .getByRole('listbox', { name: '블록 추가' })
      .getByRole('option', { name: /^이미지/ })
      .click();
    await (
      await chooser
    ).setFiles({ name: 'ui.png', mimeType: 'image/png', buffer: await png(1200, 800) });
    const img = body(page).locator('img').first();
    await expect(img).toBeVisible({ timeout: 20_000 });
    await img.hover();
    await page.getByRole('button', { name: '오른쪽 정렬' }).click();
    await expect(body(page).locator('[data-align="right"]')).toHaveCount(1);
    // 좌우 핸들 2개 — 오른쪽 핸들을 왼쪽으로 끌어 줄인다(이미 최대 폭일 수 있음)
    const handle = page.getByRole('separator', { name: '이미지 크기 조절' }).last();
    await expect(handle).toBeVisible();
    const w0 = (await img.boundingBox())!.width;
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x - 150, hb.y + hb.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await img.boundingBox())!.width).not.toBe(w0);
    await body(page).getByPlaceholder('캡션 추가').first().fill('그림 설명');
    await expect(body(page).getByPlaceholder('캡션 추가').first()).toHaveValue('그림 설명');
    await body(page).getByPlaceholder('캡션 추가').first().press('Enter');
    await expect
      .poll(async () => JSON.stringify(await stored(s, pid)), { timeout: 15_000 })
      .toContain('그림 설명');
    await img.hover();
    await page.getByRole('button', { name: '크게 보기' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('FILE-03 파일 접근', () => {
  test('FILE-03 파일 URL은 5분 서명 URL, 발급 때 페이지 보기 권한 확인 — 권한 없는 사용자는 404', async () => {
    const p = await createPage(s, { teamspaceId: ts.id }, `권한파일 ${uniq()}`);
    const up = await upload(s, p.id, 'secret.txt', 'text/plain', Buffer.from('top secret'));
    const u = await waitReady(s, up.file.id, p.id);
    const ttl = new Date(u.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(280_000);
    expect(ttl).toBeLessThanOrEqual(300_000 + 2_000);
    expect((await outsider.call('GET', `/files/${up.file.id}/url`)).status).toBe(404);
    expect(
      (await outsider.call('GET', `/files/00000000-0000-7000-8000-000000000000/url`)).body,
    ).toEqual((await outsider.call('GET', `/files/${up.file.id}/url`)).body);
    // 서명 변조·만료는 거부
    const forged = new URL(u.url, BASE_URL);
    if (forged.searchParams.has('sig')) {
      forged.searchParams.set('sig', 'A'.repeat(43));
      expect((await fetch(forged, { redirect: 'manual' })).status).toBeGreaterThanOrEqual(400);
      const expired = new URL(u.url, BASE_URL);
      expired.searchParams.set('exp', String(Math.floor(Date.now() / 1000) - 10));
      expect((await fetch(expired, { redirect: 'manual' })).status).toBeGreaterThanOrEqual(400);
    }
    // 업로드도 남의 페이지에는 못 한다
    expect(
      (
        await outsider.call('POST', '/files/uploads', {
          pageId: p.id,
          name: 'x.txt',
          size: 1,
          mime: 'text/plain',
        })
      ).status,
    ).toBe(404);
  });

  test('FILE-03 다운로드는 attachment(이미지 미리보기 제외), 실행 파일도 내용 그대로', async () => {
    const p = await createPage(s, { teamspaceId: ts.id }, `다운로드 ${uniq()}`);
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x90)]);
    const up = await upload(s, p.id, 'tool.exe', 'application/x-msdownload', exe);
    const u = await waitReady(s, up.file.id, p.id);
    const r = await fetch(new URL(u.url, BASE_URL));
    expect(r.headers.get('content-disposition') ?? '').toMatch(/attachment/);
    expect(Buffer.from(await r.arrayBuffer()).equals(exe)).toBe(true);
    const pic = await upload(s, p.id, 'p.png', 'image/png', await png(50, 50));
    await waitReady(s, pic.file.id, p.id, true); // 형식 판별(worker)이 끝난 뒤
    const pu = (await s.call('GET', `/files/${pic.file.id}/url?disposition=inline`)).body.url;
    const pr = await fetch(new URL(pu, BASE_URL));
    expect(pr.headers.get('content-disposition') ?? 'inline').not.toMatch(/attachment/);
    expect(pr.headers.get('content-type')).toBe('image/png');
  });
});
