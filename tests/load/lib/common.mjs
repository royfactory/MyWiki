// 부하·장애 스크립트 공용 (Node 22). 의존성은 apps/server의 것을 빌려 쓴다(tests/load는 패키지가 아니다).
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const req = createRequire(join(ROOT, 'apps/server/package.json'));
const imp = async (name) => import(pathToFileURL(req.resolve(name)).href);

export const Y = await imp('yjs');
export const WebSocket = (await imp('ws')).default;
export const { HocuspocusProvider, HocuspocusProviderWebsocket } =
  await imp('@hocuspocus/provider');

export const RUN = process.env.LIBRO_LOAD_RUN_DIR ?? '/tmp/libro-load';
export const DATA = join(RUN, 'data');
export const RESULTS = join(RUN, 'results');
mkdirSync(DATA, { recursive: true });
mkdirSync(RESULTS, { recursive: true });

export const API = process.env.LOAD_API ?? 'http://127.0.0.1:4400/api/v1';
export const GATEWAY = process.env.LOAD_GATEWAY ?? 'ws://127.0.0.1:4401/rt';
export const COLLAB = process.env.LOAD_COLLAB ?? 'ws://127.0.0.1:4403/collab';
export const COLLAB2 = process.env.LOAD_COLLAB2 ?? 'ws://127.0.0.1:4404/collab';
export const INTERNAL = process.env.LOAD_COLLAB_INTERNAL ?? 'http://127.0.0.1:4413';
export const INTERNAL_TOKEN = 'libro-load-internal-token-0123456789abcdef';
export const ORIGIN = 'http://localhost:5273';
export const PASSWORD = 'libro-load-1234';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => performance.timeOrigin + performance.now();

export function pct(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
export function summary(values) {
  const r = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    n: values.length,
    p50: r(pct(values, 50)),
    p95: r(pct(values, 95)),
    p99: r(pct(values, 99)),
    max: r(values.length ? Math.max(...values) : null),
  };
}

export async function api(token, method, path, body, headers = {}) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string'
        ? { 'content-type': 'application/json' }
        : {}),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : typeof body === 'string' || body instanceof Uint8Array
          ? body
          : JSON.stringify(body),
  });
  const text = await r.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return { status: r.status, body: json };
}

/** 로그인 (사용자마다 다른 X-Forwarded-For — 부하 인스턴스는 LIBRO_TRUST_PROXY=1) */
export async function login(email, i = 0) {
  const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255 || 1}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await api(
      null,
      'POST',
      '/auth/login',
      { email, password: PASSWORD },
      { 'x-forwarded-for': ip },
    );
    if (r.status === 200) return { token: r.body.accessToken, userId: r.body.user.id, email };
    if (r.status !== 429) throw new Error(`login ${email} ${r.status} ${JSON.stringify(r.body)}`);
    await sleep(2000);
  }
  throw new Error(`login ${email} rate limited`);
}

/** load0001..N 로그인 (동시 8개). 12분 안에 받은 토큰은 다시 쓴다. indices를 주면 그 번호들 */
export async function loadUsers(n, { from = 1, indices } = {}) {
  const file = join(DATA, 'tokens.json');
  const cache = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const fresh = (t) => t && Date.now() - t.at < 12 * 60_000;
  const nums = indices ?? Array.from({ length: n }, (_, k) => from + k);
  n = nums.length;
  const emails = nums.map((i) => `load${String(i).padStart(4, '0')}@sae-a.test`);
  const out = new Array(n);
  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (;;) {
        const k = next++;
        if (k >= n) return;
        const e = emails[k];
        if (!fresh(cache[e])) cache[e] = { ...(await login(e, nums[k])), at: Date.now() };
        out[k] = cache[e];
      }
    }),
  );
  writeFileSync(file, JSON.stringify(cache));
  return out;
}

/** LT-01(첫 팀스페이스) 멤버 = load 번호 ≡ 1 (mod 20) → 편집 가능 */
export const lt1Members = (n, skip = 0) => Array.from({ length: n }, (_, k) => (skip + k) * 20 + 1);

/** 문서 안 표식 `M|<client>|<seq>|<ms>` 모음 */
export const MARK = /M\|(\d+)\|(\d+)\|(\d+(?:\.\d+)?)/g;
export function markers(doc) {
  const s = doc.getXmlFragment('default').toString();
  return new Set([...s.matchAll(MARK)].map((m) => `${m[1]}|${m[2]}`));
}
/** 문단 하나 끝에 추가 (한 트랜잭션: 요소 + 글자) */
export function appendMarker(doc, client, seq) {
  const frag = doc.getXmlFragment('default');
  doc.transact(() => {
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, `M|${client}|${seq}|${now().toFixed(1)}`);
    p.insert(0, [t]);
    frag.push([p]);
  });
}
/** 다른 클라이언트가 넣은 표식의 반영 지연 (ms) */
export function observeMarkers(doc, self, onLatency) {
  doc.getXmlFragment('default').observe((ev) => {
    if (ev.transaction.local) return;
    const t = now();
    for (const item of ev.changes.added)
      for (const el of item.content.getContent()) {
        const m = /M\|(\d+)\|(\d+)\|(\d+(?:\.\d+)?)/.exec(el.toString?.() ?? '');
        if (m && Number(m[1]) !== self) onLatency(t - Number(m[3]));
      }
  });
}

export const fixtures = () => JSON.parse(readFileSync(join(DATA, 'fixtures.json'), 'utf8'));

/** 공동 편집 문서 열기 → { provider, doc, synced(ms) } */
export async function openDoc(token, pageId, { url = COLLAB, timeoutMs = 20_000 } = {}) {
  const t = await api(token, 'POST', '/collab/tickets', { pageId });
  if (t.status !== 200) throw new Error(`collab ticket ${t.status} ${JSON.stringify(t.body)}`);
  const doc = new Y.Doc();
  const started = now();
  let authFailed = null;
  const socket = new HocuspocusProviderWebsocket({
    url,
    WebSocketPolyfill: WebSocket,
    maxAttempts: 0,
  });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: t.body.documentName,
    document: doc,
    token: async () => {
      // 재연결할 때마다 새 티켓 (60초 1회용)
      const again = await api(token, 'POST', '/collab/tickets', { pageId });
      return again.body.ticket;
    },
    onAuthenticationFailed: ({ reason }) => (authFailed = reason),
  });
  provider.attach?.();
  const deadline = Date.now() + timeoutMs;
  while (!provider.isSynced) {
    if (authFailed) throw new Error(`collab auth failed: ${authFailed}`);
    if (Date.now() > deadline) throw new Error('collab sync timeout');
    await sleep(5);
  }
  return {
    provider,
    socket,
    doc,
    syncedMs: now() - started,
    destroy: () => (provider.destroy(), socket.destroy()),
  };
}

export async function internalCommand(pageId, command) {
  const r = await fetch(`${INTERNAL}/internal/docs/${pageId}/commands`, {
    method: 'POST',
    headers: { authorization: `Bearer ${INTERNAL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  if (!r.ok) throw new Error(`internal command ${r.status} ${await r.text()}`);
  return r.json();
}

export function saveResult(name, data) {
  const file = join(RESULTS, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(data, null, 2));
  console.log(JSON.stringify(data, null, 2));
  console.log(`→ ${file}`);
  return file;
}

/** 측정마다 새 페이지 (LT-01, admin) — 이전 표식이 쌓이지 않게 */
export async function newPage(title) {
  const admin = await login('admin@sae-a.test', 1);
  const f = fixtures();
  const r = await api(admin.token, 'POST', '/pages', { teamspaceId: f.teamspaces[0], title });
  if (r.status !== 201) throw new Error(`page ${r.status}`);
  return r.body.page.id;
}
