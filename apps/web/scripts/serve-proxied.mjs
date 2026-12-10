// 사용자 화면(프록시) 서버 — 포트 5280. 하위 경로 프록시(https://<cloudfront>/code/ports/5280/) 뒤에서 세아리브로를 연다.
// - dist-proxied(base = LIBRO_PROXIED_BASE_PATH로 빌드)를 서빙하고, SPA 경로는 index.html로 돌려준다
// - {base}api → api(4200), {base}rt → gateway(4201, WebSocket), {base}collab → collab(4203, WebSocket)
// - {base}s3 → 스토리지(8433) Presigned 중계(서명 검증 후, s3-proxy.mjs)
// - Refresh 쿠키 Path(/api/v1/auth)를 기준 경로가 붙은 주소({base}api/v1/auth)로 바꾼다
// - 앞단 프록시가 접두사를 떼고 넘기든(/assets/…) 그대로 넘기든(/code/ports/5280/assets/…) 둘 다 처리한다 (04 §11.2)
// 사용: pnpm proxied (빌드 + 실행) 또는 pnpm --filter @libro/web serve:proxied. 운영용이 아니다.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPRESSIBLE, pickEncoding } from './precompress.mjs';
import { createS3Relay } from './s3-proxy.mjs';
import { securityHeaders } from './security-headers.mjs';

const DIST = fileURLToPath(new URL('../dist-proxied', import.meta.url));

// 저장소 루트 .env (이미 환경 변수에 있으면 그것을 쓴다)
const env = { ...process.env };
try {
  const text = readFileSync(fileURLToPath(new URL('../../../.env', import.meta.url)), 'utf8');
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {
  // .env가 없으면 환경 변수만
}

/** "/code/ports/5280" → "/code/ports/5280/" */
export const normalizeBase = (raw) =>
  `/${String(raw ?? '/')
    .trim()
    .replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');

// 기준 경로는 빌드 결과(index.html의 스크립트 경로)에서 읽는다 — 빌드와 실행의 값이 어긋나지 않게
const builtBase = (() => {
  try {
    return readFileSync(join(DIST, 'index.html'), 'utf8').match(/src="([^"]*?)assets\//)?.[1];
  } catch {
    return undefined;
  }
})();
const BASE = normalizeBase(builtBase ?? env.LIBRO_PROXIED_BASE_PATH ?? '/code/ports/5280/');
const PORT = Number(env.LIBRO_PROXIED_PORT ?? 5280);
const HOST = env.LIBRO_PROXIED_HOST ?? '127.0.0.1';
const API = Number(env.LIBRO_API_PORT ?? 4200);
const GATEWAY = Number(env.LIBRO_GATEWAY_PORT ?? 4201);
const COLLAB = Number(env.LIBRO_COLLAB_PORT ?? 4203);
const S3_ENDPOINT =
  env.LIBRO_S3_PUBLIC_ENDPOINT ?? env.LIBRO_S3_ENDPOINT ?? 'http://localhost:8433';
const S3_MOUNT = '/s3';

const s3Relay = createS3Relay({
  endpoint: S3_ENDPOINT,
  accessKey: env.LIBRO_S3_ACCESS_KEY ?? '',
  secretKey: env.LIBRO_S3_SECRET_KEY ?? '',
  region: env.LIBRO_S3_REGION ?? 'us-east-1',
  mount: S3_MOUNT,
});

const extraHosts = (env.LIBRO_EXTRA_WEB_ORIGINS ?? '')
  .split(',')
  .map((o) => {
    try {
      return new URL(o.trim()).host;
    } catch {
      return null;
    }
  })
  .filter(Boolean);

/** 앞단이 알려 준 프로토콜(x-forwarded-proto)을 먼저 믿는다. 없으면 Host가 앞단 origin과 같은지 본다 */
function isHttps(req) {
  if (env.LIBRO_PROXIED_HTTPS === '1') return true;
  const proto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (proto) return proto === 'https';
  return extraHosts.includes(String(req.headers.host ?? ''));
}

const headerCache = new Map();
function headersFor(req) {
  const https = isHttps(req);
  const host = String(req.headers.host ?? '');
  const key = `${https}|${host}`;
  let h = headerCache.get(key);
  if (!h) {
    h = securityHeaders({ https, host, storageOrigins: [] });
    if (headerCache.size > 50) headerCache.clear();
    headerCache.set(key, h);
  }
  return h;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

/** 기준 경로가 붙어 왔으면 뗀다. 프록시가 일부만 떼는 경우(/ports/5280/…)도 */
const PREFIXES = [...new Set([BASE, `/ports/${PORT}/`])].filter((p) => p !== '/');
export function strip(url) {
  for (const p of PREFIXES) {
    if (url.startsWith(p)) return '/' + url.slice(p.length);
    if (url === p.slice(0, -1)) return '/';
  }
  return url;
}
const under = (url, mount) =>
  url === mount || url.startsWith(`${mount}/`) || url.startsWith(`${mount}?`);

// B9: 큰 본문(아바타 5MB 초과 등)을 업스트림이 다 받기 전에 413으로 답하고 닫으면, 읽지 않은 본문 때문에 연결이 RST로
// 끊겨 응답 바이트가 커널에서 버려지고(EPIPE·ECONNRESET) 502가 됐다. 브라우저는 Expect를 보내지 않으므로
// 큰 본문은 헤더만 먼저 보내고 잠깐(EARLY_REPLY_MS) 이른 응답을 기다린 뒤 본문을 흘린다. 이른 응답이 오면 본문은 보내지 않는다.
// 응답 헤더를 받은 뒤의 요청 쓰기 오류는 무시하고 그 응답을 그대로 전달한다
export const LARGE_BODY_BYTES = 256 * 1024;
export const EARLY_REPLY_MS = 250;

function proxyHttp(req, res, port, url) {
  let responded = false;
  let bodyDone = false;
  const up = request(
    {
      host: '127.0.0.1',
      port,
      path: url,
      method: req.method,
      headers: {
        ...req.headers,
        host: `localhost:${port}`,
        'x-forwarded-host': req.headers['x-forwarded-host'] ?? req.headers.host ?? '',
        'x-forwarded-proto': isHttps(req) ? 'https' : 'http',
        'x-forwarded-prefix': BASE,
      },
    },
    (r) => {
      responded = true;
      const early = !bodyDone;
      if (early) {
        // 본문을 다 보내기 전에 온 응답(413·401 등): 남은 요청 본문은 읽어서 버리고(브라우저 쪽을 RST로 끊지 않게),
        // 응답이 끝나면 업스트림 연결을 닫는다
        req.unpipe(up);
        req.resume();
        r.on('end', () => up.destroy());
      }
      const headers = { ...r.headers };
      const cookies = headers['set-cookie'];
      // Refresh 쿠키 Path 보정: 서버는 base 없이(/api/v1/auth) 내려준다 → 브라우저 주소에 맞게
      if (cookies && BASE !== '/')
        headers['set-cookie'] = cookies.map((c) => c.replace(/Path=\/api\//i, `Path=${BASE}api/`));
      res.writeHead(r.statusCode ?? 502, headers);
      r.pipe(res);
    },
  );
  req.on('end', () => {
    bodyDone = true;
  });
  up.on('error', () => {
    req.unpipe(up);
    req.resume();
    // 응답 헤더를 이미 받았으면 이후 요청 쓰기 오류(EPIPE·ECONNRESET)는 무시한다
    if (responded) return;
    // 쓰기 오류가 응답보다 먼저 올 수 있다 → 잠깐 기다렸다가 그래도 응답이 없으면 502
    setTimeout(() => {
      if (responded) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: { code: 'SERVICE_UNAVAILABLE', message: 'upstream unreachable' },
        }),
      );
    }, 200);
  });
  const len = Number(req.headers['content-length'] ?? 0);
  const large = len > LARGE_BODY_BYTES || (!len && req.headers['transfer-encoding'] !== undefined);
  if (!large) return void req.pipe(up);
  up.flushHeaders();
  setTimeout(() => {
    if (!responded && !up.destroyed) req.pipe(up);
  }, EARLY_REPLY_MS);
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  if (!existsSync(join(DIST, 'index.html')))
    return res
      .writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      .end('dist-proxied가 없습니다. pnpm proxied:build 를 먼저 실행하세요.');
  let path;
  try {
    path = decodeURIComponent(url.split('?')[0]);
  } catch {
    return res.writeHead(400).end();
  }
  let file = normalize(join(DIST, path));
  if (file !== DIST && !file.startsWith(DIST + sep)) return res.writeHead(403).end();
  const isAsset = path.startsWith('/assets/');
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // 없는 해시 자산은 404(옛 index.html이 새 배포에서 엉뚱한 HTML을 JS로 받지 않게), 나머지는 SPA
    if (isAsset || extname(path)) return res.writeHead(404, headersFor(req)).end();
    file = join(DIST, 'index.html');
  }
  const html = file.endsWith('index.html');
  // NFR-01·05 빌드 때 만든 .br·.gz가 있으면 Accept-Encoding에 맞춰 보낸다 (precompress.mjs)
  const enc = pickEncoding(req.headers['accept-encoding'], file);
  res.writeHead(200, {
    ...headersFor(req),
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    // index.html·theme-init.js는 늘 새로 확인. 해시가 붙은 assets만 오래 둔다
    'cache-control': isAsset && !html ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(COMPRESSIBLE.has(extname(file)) ? { vary: 'Accept-Encoding' } : {}),
    ...(enc ? { 'content-encoding': enc.name } : {}),
    'content-length': statSync(enc ? enc.path : file).size,
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(enc ? enc.path : file).pipe(res);
}

const server = createServer((req, res) => {
  const raw = req.url ?? '/';
  // 접두사 없이 기준 경로만 열면(/code/ports/5280) 슬래시를 붙여 보낸다 (상대 자산 경로가 맞게)
  if (BASE !== '/' && raw === BASE.slice(0, -1))
    return res.writeHead(308, { location: BASE }).end();
  const url = strip(raw);
  if (under(url, '/api')) return proxyHttp(req, res, API, url);
  if (under(url, S3_MOUNT)) {
    req.url = url;
    return s3Relay(req, res);
  }
  if (under(url, '/healthz')) return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  return serveStatic(req, res, url);
});

// WebSocket: {base}rt → gateway, {base}collab → collab. 업그레이드 요청을 그대로 넘기고 소켓을 잇는다
server.on('upgrade', (req, socket, head) => {
  const url = strip(req.url ?? '/');
  const port = under(url, '/rt') ? GATEWAY : under(url, '/collab') ? COLLAB : null;
  if (!port) return socket.destroy();
  const up = connect(port, '127.0.0.1', () => {
    const headers = Object.entries(req.headers)
      .filter(([k]) => !['host', 'x-forwarded-proto', 'x-forwarded-prefix'].includes(k))
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
    up.write(
      [
        `GET ${url} HTTP/1.1`,
        `host: localhost:${port}`,
        `x-forwarded-proto: ${isHttps(req) ? 'https' : 'http'}`,
        `x-forwarded-prefix: ${BASE}`,
        ...headers,
        '',
        '',
      ].join('\r\n'),
    );
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const close = () => {
    up.destroy();
    socket.destroy();
  };
  up.on('error', close);
  socket.on('error', close);
});

server.listen(PORT, HOST, () =>
  console.log(
    `libro proxied: http://${HOST}:${PORT}${BASE} (base ${BASE}) → api :${API}, rt :${GATEWAY}, collab :${COLLAB}, s3 ${S3_MOUNT} → ${S3_ENDPOINT}`,
  ),
);
