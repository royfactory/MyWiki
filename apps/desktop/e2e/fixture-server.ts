import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// 가짜 웹 앱 (base path /wiki/). 브리지가 있으면 알림 클릭·딥링크를 window.__events에 쌓고 그 페이지로 pushState한다
// (실제 웹 연동은 apps/web/src/lib/platform이 한다 — 여기서는 셸이 올바른 값을 넘기는지만 본다).
// ?listen=0 이면 구독하지 않는다 → 셸이 페이지 주소를 직접 여는지 본다
export const BASE = '/wiki/';
const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>fixture</title></head>
<body>
<a id="ext" href="https://example.com/out" target="_blank">ext</a>
<a id="outbase" href="/other">outside base</a>
<a id="newwin" href="${BASE}p/0193a1b2-0000-7000-8000-0000000000ff" target="_blank">new window</a>
<script>
  window.__events = [];
  const d = window.libroDesktop;
  if (d && new URLSearchParams(location.search).get('listen') !== '0') {
    d.onNotificationClick((t) => {
      window.__events.push({ type: 'notification-click', t });
      history.pushState(null, '', '${BASE}p/' + t.pageId + (t.threadId ? '?thread=' + t.threadId : ''));
    });
    d.onDeepLink((l) => {
      window.__events.push({ type: 'deep-link', l });
      history.pushState(null, '', '${BASE}p/' + l.pageId + '?via=bridge');
    });
  }
</script></body></html>`;

export async function startFixture(): Promise<{ origin: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url?.startsWith(BASE) ? PAGE : '<!doctype html><title>outside</title>outside');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
