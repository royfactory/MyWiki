// 장애 중 편집 클라이언트 (NFR-06, RT-08·09). run-case.sh가 띄우고 그동안 프로세스·컨테이너를 죽인다.
//   node tests/load/chaos/chaos-edit.mjs CASE=collab-kill [CLIENTS=5] [DURATION_S=40] [INTERVAL_MS=200] [URLS=a,b] [API_WRITES=1] [PAGE=<id>]
// - 클라이언트마다 INTERVAL_MS마다 표식 문단을 넣는다(끊긴 동안에도 — 로컬에 쌓였다가 재연결 때 보낸다)
// - 연결이 끊기면 HocuspocusProvider가 재연결(지수 백오프). URLS가 둘 이상이면 끊길 때 다음 주소로(로드 밸런서 흉내)
// - API_WRITES=1: 0.5초마다 POST /pages (Idempotency-Key, 실패하면 같은 키로 다시) → 중복·유실 확인
// 끝: 재연결·수렴 대기 → 모두 닫고 → 새 연결(DB에서 읽음)에 보낸 표식이 전부 있는지
import { randomUUID } from 'node:crypto';
import {
  api,
  appendMarker,
  COLLAB,
  fixtures,
  loadUsers,
  newPage,
  lt1Members,
  markers,
  now,
  observeMarkers,
  openDoc,
  saveResult,
  sleep,
  summary,
} from '../lib/common.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const CASE = arg.CASE ?? 'manual';
const CLIENTS = Number(arg.CLIENTS ?? 5);
const DURATION_S = Number(arg.DURATION_S ?? 40);
const INTERVAL_MS = Number(arg.INTERVAL_MS ?? 200);
const URLS = (arg.URLS ?? COLLAB).split(',');
const fx = fixtures();
const PAGE = arg.PAGE ?? (await newPage(`장애 ${CASE} ${new Date().toISOString()}`));

const users = await loadUsers(0, { indices: lt1Members(CLIENTS + 1, 40) });
const lat = [];
const clients = [];
let disconnects = 0;
for (let c = 0; c < CLIENTS; c++) {
  const urlIdx = { i: c % URLS.length };
  const d = await openDoc(users[c].token, PAGE, { url: URLS[urlIdx.i] });
  d.socket.configuration.maxDelay = 5000;
  d.socket.on('disconnect', () => {
    disconnects++;
    if (URLS.length > 1) {
      urlIdx.i = (urlIdx.i + 1) % URLS.length;
      d.socket.configuration.url = URLS[urlIdx.i];
    }
  });
  observeMarkers(d.doc, c, (ms) => lat.push({ at: now(), ms }));
  clients.push(d);
}
console.log(`[${CASE}] ${CLIENTS} clients on ${PAGE} (${URLS.join(', ')}), ${DURATION_S}s`);

const sent = new Set();
const t0 = now();
const until = Date.now() + DURATION_S * 1000;
const apiWrites = {
  keys: new Set(),
  ok: 0,
  retries: 0,
  failedFinal: 0,
  prefix: arg.PREFIX ?? `chaos-${CASE}-${Date.now()}`,
};
const writer = async () => {
  if (arg.API_WRITES !== '1') return;
  const u = users[CLIENTS];
  let n = 0;
  while (Date.now() < until) {
    const key = randomUUID();
    apiWrites.keys.add(key);
    const title = `${apiWrites.prefix}-${n++}`;
    let done = false;
    for (let a = 0; a < 30 && !done; a++) {
      try {
        const r = await api(
          u.token,
          'POST',
          '/pages',
          { teamspaceId: fx.teamspaces[0], title },
          { 'idempotency-key': key },
        );
        if (r.status === 201 || r.status === 200) {
          done = true;
          apiWrites.ok++;
        } else apiWrites.retries++;
      } catch {
        apiWrites.retries++;
      }
      if (!done) await sleep(500);
    }
    if (!done) apiWrites.failedFinal++;
    await sleep(500);
  }
};
await Promise.all([
  writer(),
  ...clients.map(async (cl, c) => {
    let seq = 0;
    while (Date.now() < until) {
      appendMarker(cl.doc, c, seq);
      sent.add(`${c}|${seq}`);
      seq++;
      await sleep(INTERVAL_MS);
    }
  }),
]);

// 재연결·수렴 대기 (최대 90초)
const stopAt = now();
let converged = false;
for (const deadline = Date.now() + 90_000; Date.now() < deadline; await sleep(250)) {
  if (
    clients.every((cl) => {
      if (!cl.provider.isSynced) return false;
      const m = markers(cl.doc);
      return [...sent].every((k) => m.has(k));
    })
  ) {
    converged = true;
    break;
  }
}
const convergeMs = now() - stopAt;
const unsynced = clients.map((cl) => cl.provider.unsyncedChanges ?? null);
for (const cl of clients) cl.destroy();
await sleep(4000);
// 새 연결 = 서버가 DB(또는 다른 인스턴스)에서 읽은 상태
let lostAfterReload = null;
for (const url of URLS) {
  try {
    const fresh = await openDoc(users[0].token, PAGE, { url, timeoutMs: 15_000 });
    const got = markers(fresh.doc);
    lostAfterReload = [...sent].filter((k) => !got.has(k)).length;
    fresh.destroy();
    break;
  } catch {
    /* 다음 주소 */
  }
}

// API 쓰기: 제목 접두사로 만든 페이지 수 = 서로 다른 키 수인가 (중복 0)
let apiCheck = null;
if (arg.API_WRITES === '1') {
  // 중복 검사는 run-case.sh가 DB에서 (같은 접두사 제목 수 = 서로 다른 제목 수 = ok)
  apiCheck = { ...apiWrites, keys: apiWrites.keys.size };
}

// 장애 구간 전후 지연 (보낸 시각 5초 구간별 p95)
const buckets = {};
for (const { at, ms } of lat) {
  const b = Math.floor((at - t0) / 5000) * 5;
  (buckets[b] ??= []).push(ms);
}
const result = {
  scenario: `chaos ${CASE}`,
  page: PAGE,
  clients: CLIENTS,
  urls: URLS,
  durationS: DURATION_S,
  edits: sent.size,
  disconnects,
  converged,
  convergeAfterStopMs: Math.round(convergeMs),
  unsyncedAtEnd: unsynced,
  lostAfterReload,
  latencyMs: summary(lat.map((x) => x.ms)),
  p95By5s: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [`${k}s`, summary(v).p95])),
  api: apiCheck,
  pass: converged && lostAfterReload === 0,
};
saveResult(`chaos-${CASE}`, result);
process.exit(0);
