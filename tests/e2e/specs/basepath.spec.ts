import {
  API,
  BASE_URL,
  createPage,
  loginApi,
  loginUi,
  teamspaceByName,
  uniq,
} from '../support/api';
import { body } from '../support/editor';
import { expect, test } from '../support/fixtures';
import { png } from '../support/images';

// UX-08 하위 경로(/code/ports/5290/)에서 화면·링크·자산·API·WS가 모두 동작
const BASE_PATH = new URL(BASE_URL).pathname; // /code/ports/5290/
const ORIGIN = new URL(BASE_URL).origin;

test.describe('UX-08 base path', () => {
  test('UX-08 모든 자산·API·WS 요청이 base path 아래로 가고 실패 응답이 없다', async ({ page }) => {
    const s = await loginApi('park.minsu');
    const ts = await teamspaceByName(s, '생산관리');
    const p = await createPage(s, { teamspaceId: ts.id }, `베이스 ${uniq()}`);
    const bad: string[] = [];
    const outside: string[] = [];
    const sockets: string[] = [];
    page.on('response', (r) => {
      const u = new URL(r.url());
      if (u.origin !== ORIGIN) return;
      if (!u.pathname.startsWith(BASE_PATH)) outside.push(u.pathname);
      // 첫 refresh 401(로그인 전)은 정상
      if (r.status() >= 400 && !(r.status() === 401 && u.pathname.endsWith('/auth/refresh')))
        bad.push(`${r.status()} ${u.pathname}`);
    });
    page.on('websocket', (ws) => sockets.push(new URL(ws.url()).pathname));
    page.on(
      'console',
      (m) => m.type() === 'error' && !/401/.test(m.text()) && bad.push(`console: ${m.text()}`),
    );
    await loginUi(page, 'park.minsu', `p/${p.id}`);
    await expect(body(page)).toHaveAttribute('contenteditable', 'true');
    await expect(page.getByRole('banner', { name: '상단 바' }).getByText('저장됨')).toBeVisible();
    await body(page).click();
    await page.keyboard.type('base path 입력');
    // 링크는 base path 포함
    const hrefs = await page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('link')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    expect(
      hrefs.every((h) => h?.startsWith(BASE_PATH.replace(/\/$/, ''))),
      hrefs.join(','),
    ).toBe(true);
    // 깊은 링크 새로 고침
    await page.reload();
    await expect(body(page)).toContainText('base path 입력');
    expect(
      sockets.some((x) => x.startsWith(`${BASE_PATH}rt`)),
      sockets.join(','),
    ).toBe(true);
    expect(
      sockets.some((x) => x.startsWith(`${BASE_PATH}collab`)),
      sockets.join(','),
    ).toBe(true);
    expect(outside, outside.join(',')).toEqual([]);
    expect(bad, bad.join('\n')).toEqual([]);
    await s.dispose();
  });

  test('UX-08 앞단 프록시가 접두사를 떼고 넘겨도 동작하고, base만 열면 슬래시를 붙인다', async () => {
    const html = await (await fetch(BASE_URL)).text();
    const asset = /src="([^"]+\.js)"/.exec(html)![1]!;
    expect(asset.startsWith(BASE_PATH)).toBe(true);
    const stripped = asset.slice(BASE_PATH.length - 1);
    expect((await fetch(`${ORIGIN}${asset}`)).status).toBe(200);
    expect((await fetch(`${ORIGIN}${stripped}`)).status).toBe(200);
    expect((await fetch(`${ORIGIN}/api/v1/healthz`)).status).toBe(200);
    const noSlash = await fetch(`${ORIGIN}${BASE_PATH.replace(/\/$/, '')}`, { redirect: 'manual' });
    expect(noSlash.status).toBe(308);
    expect(noSlash.headers.get('location')).toBe(BASE_PATH);
    // Refresh 쿠키 Path는 base 포함
    const r = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ email: 'park.minsu@sae-a.test', password: 'libro-dev-1234' }),
    });
    expect(r.headers.get('set-cookie')).toContain(`Path=${BASE_PATH}api/v1/auth`);
  });

  test('UX-08 프록시 경유 요청 본문 한도 초과도 서버 오류 코드(413)를 그대로 받는다', async () => {
    // 아바타 5MB 초과: api 직접(4300)은 413. 브라우저처럼 Expect 헤더 없이 보낸다
    const s = await loginApi('choi.jiwon');
    const big = Buffer.concat([await png(10, 10), Buffer.alloc(5 * 1024 * 1024 + 10)]);
    // QA7: 프록시는 한도를 넘는 순간 413을 보내고 연결을 닫는다. 클라이언트가 본문을 아직 쓰는 중이면
    // 쓰기 쪽에서 EPIPE·ECONNRESET이 나지만 응답(413)은 이미 와 있다 → 응답 이벤트로 상태 코드를 확인한다
    const { request } = await import('node:http');
    const res = await new Promise<{ status: number | null; body: string; writeErr: string | null }>(
      (resolve, reject) => {
        let writeErr: string | null = null;
        let settled = false;
        const done = (v: { status: number | null; body: string }) => {
          if (settled) return;
          settled = true;
          resolve({ ...v, writeErr });
        };
        const req = request(`${API}/me/avatar`, {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${s.token}`,
            'content-type': 'image/png',
            'content-length': String(big.length),
            origin: ORIGIN,
          },
        });
        req.on('response', (res) => {
          let body = '';
          res.on('data', (c) => (body += String(c)));
          res.on('end', () => done({ status: res.statusCode ?? null, body }));
          res.on('error', () => done({ status: res.statusCode ?? null, body }));
        });
        req.on('error', (e: NodeJS.ErrnoException) => {
          if (e.code === 'EPIPE' || e.code === 'ECONNRESET') {
            writeErr = e.code;
            // 응답이 먼저 와 있으면 response 쪽이 끝낸다. 끝내 응답이 없으면 실패로 본다
            setTimeout(() => done({ status: null, body: `no response (${e.code})` }), 2_000);
          } else reject(e);
        });
        req.end(big);
      },
    );
    test.info().annotations.push({
      type: 'note',
      description: `413 확인: status ${res.status}, 쓰기 오류 ${res.writeErr ?? '없음'}`,
    });
    expect(res.status, `proxy status ${res.status} ${res.body}`).toBe(413);
    await s.dispose();
  });
});
