// NFR-03 공동 편집 연결 2,000 (Node Hocuspocus 클라이언트) + 이벤트 부하 드라이버
//   node tests/load/nfr03-collab.mjs [CONNS=2000] [HOLD_S=180] [EVENT_EVERY_MS=2000]
// - 페이지 200개(LT-01~20 각 10개) × 연결 10개. 사용자: 팀스페이스마다 멤버 5명 × 연결 20개(사용자당 상한 50 안)
// - 유지하는 동안 페이지마다 5초에 한 번 편집 → 같은 페이지 다른 연결의 반영 지연(2,000 연결 상태의 NFR-02)
// - EVENT_EVERY_MS마다 LT-02에 페이지 생성(제목 `LT|<ms>`) → k6 ws-events.js가 page.created 수신 지연을 잰다
import {
  api,
  appendMarker,
  fixtures,
  loadUsers,
  observeMarkers,
  openDoc,
  saveResult,
  sleep,
  summary,
} from './lib/common.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const CONNS = Number(arg.CONNS ?? 2000);
const HOLD_S = Number(arg.HOLD_S ?? 180);
const EVENT_EVERY_MS = Number(arg.EVENT_EVERY_MS ?? 2000);
const fx = fixtures();
const pages = fx.connPages; // 200, 팀스페이스 순서대로 10개씩
const perPage = Math.ceil(CONNS / pages.length);

// 팀스페이스 j(0..19)의 멤버 = load 번호 ≡ j+1 (mod 20). 팀스페이스마다 5명
const idx = [];
for (let j = 0; j < 20; j++) for (let k = 0; k < 5; k++) idx.push(1000 + k * 20 + j + 1);
const users = await loadUsers(0, { indices: idx });
const userFor = (pageIdx, conn) => users[Math.floor(pageIdx / 10) * 5 + (conn % 5)];

const t0 = Date.now();
const conns = [];
const syncMs = [];
let failed = 0;
let opened = 0;
const lat = [];
// 동시 40개씩 연다
const jobs = [];
for (let p = 0; p < pages.length; p++)
  for (let c = 0; c < perPage && jobs.length < CONNS; c++) jobs.push([p, c]);
let next = 0;
await Promise.all(
  Array.from({ length: 40 }, async () => {
    while (next < jobs.length) {
      const [p, c] = jobs[next++];
      try {
        const d = await openDoc(userFor(p, c).token, pages[p], { timeoutMs: 30_000 });
        observeMarkers(d.doc, p * 1000 + c, (ms) => lat.push(ms));
        conns.push({ ...d, p, c });
        syncMs.push(d.syncedMs);
        if (++opened % 250 === 0) console.log(`opened ${opened}`);
      } catch (err) {
        if (failed++ < 5) console.error(String(err));
      }
    }
  }),
);
const connectS = (Date.now() - t0) / 1000;
console.log(`collab ${opened}/${CONNS} open in ${connectS.toFixed(1)}s, holding ${HOLD_S}s`);

// LT-02 멤버(load0002)가 페이지를 만든다
const creator = (await loadUsers(0, { indices: [2] }))[0];
const lt2 = fx.teamspaces[1];
let created = 0;
let stop = false;
const until = Date.now() + HOLD_S * 1000;
const driver = (async () => {
  while (!stop && Date.now() < until) {
    const r = await api(creator.token, 'POST', '/pages', {
      teamspaceId: lt2,
      title: `LT|${Date.now()}`,
    });
    if (r.status === 201) created++;
    await sleep(EVENT_EVERY_MS);
  }
})();

// 페이지마다 첫 연결이 5초에 한 번 편집
const editors = conns.filter((c) => c.c === 0);
let edits = 0;
const editLoop = (async () => {
  let seq = 0;
  while (Date.now() < until) {
    for (const e of editors) {
      appendMarker(e.doc, e.p * 1000 + e.c, seq);
      edits++;
      await sleep(5000 / editors.length);
    }
    seq++;
    if (!editors.length) await sleep(1000); // CONNS=0: 이벤트 드라이버만
  }
})();
await Promise.all([editLoop, driver]);
stop = true;
const connected = conns.filter(
  (c) => c.provider.isSynced && c.socket.status === 'connected',
).length;
for (const c of conns) c.destroy();

saveResult('nfr03-collab', {
  scenario: 'NFR-03 collab 2,000 connections',
  target: CONNS,
  opened,
  failed,
  connectedAtEnd: connected,
  connectSeconds: connectS,
  syncMs: summary(syncMs),
  holdS: HOLD_S,
  edits,
  editLatencyMs: summary(lat),
  pageCreatedEvents: created,
  pass: opened === CONNS && connected === CONNS,
});
process.exit(0);
