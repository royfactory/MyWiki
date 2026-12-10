// NFR-02 공동 편집 반영 p95 300ms · 30명 동시 편집 유실 0·수렴 (Yjs Node 클라이언트)
//   node tests/load/nfr02-collab-edit.mjs [CLIENTS=30] [PROCS=6] [DURATION_S=60] [INTERVAL_MS=500] [URLS=ws://..4403/collab,ws://..4404/collab]
// 각 클라이언트가 INTERVAL_MS(±50%)마다 `M|client|seq|ms` 문단을 끝에 넣고, 다른 클라이언트가 받은 시각과 뺀다(같은 머신 시계).
// 클라이언트를 PROCS개 자식 프로세스로 나눈다 — 한 프로세스에 30개를 모으면 측정 쪽 이벤트 루프가 밀려 지연이 부풀었다(서버는 유휴).
// 끝나면: 모든 클라이언트 수렴(같은 글·같은 상태 벡터), 표식 유실 0, 전부 닫고 DB에서 다시 열어도 표식 전부(내구성)
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import {
  appendMarker,
  COLLAB,
  loadUsers,
  lt1Members,
  markers,
  newPage,
  now,
  observeMarkers,
  openDoc,
  saveResult,
  sleep,
  summary,
  Y,
} from './lib/common.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const CLIENTS = Number(arg.CLIENTS ?? 30);
const PROCS = Math.min(CLIENTS, Number(arg.PROCS ?? 6));
const DURATION_S = Number(arg.DURATION_S ?? 60);
const INTERVAL_MS = Number(arg.INTERVAL_MS ?? 500);
const URLS = (arg.URLS ?? COLLAB).split(',');

if (arg.ROLE === 'child') {
  // ── 자식: 클라이언트 몇 개 ──
  const ids = arg.IDS.split(',').map(Number);
  const users = await loadUsers(0, { indices: ids.map((c) => lt1Members(CLIENTS)[c]) });
  const lat = [];
  const clients = [];
  for (const [k, c] of ids.entries()) {
    const d = await openDoc(users[k].token, arg.PAGE, { url: URLS[c % URLS.length] });
    observeMarkers(d.doc, c, (ms) => lat.push(ms));
    clients.push({ c, ...d });
  }
  const loop = monitorEventLoopDelay({ resolution: 10 });
  const send = (m) => process.send(m);
  send({ t: 'ready', sync: clients.map((x) => x.syncedMs) });
  process.on('message', async (m) => {
    if (m.t === 'go') {
      loop.enable();
      const sent = [];
      const until = m.at + DURATION_S * 1000;
      while (Date.now() < m.at) await sleep(5);
      await Promise.all(
        clients.map(async (cl) => {
          for (let seq = 0; Date.now() < until; seq++) {
            appendMarker(cl.doc, cl.c, seq);
            sent.push(`${cl.c}|${seq}`);
            await sleep(INTERVAL_MS * (0.5 + Math.random()));
          }
        }),
      );
      loop.disable();
      send({ t: 'sent', sent, loopP99: loop.percentile(99) / 1e6 });
    } else if (m.t === 'check') {
      const all = m.sent;
      let ok = false;
      for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(200)) {
        ok = clients.every((cl) => {
          const s = markers(cl.doc);
          return all.every((k) => s.has(k));
        });
        if (ok) break;
      }
      const hash = (b) => createHash('sha256').update(b).digest('hex');
      send({
        t: 'checked',
        ok,
        texts: clients.map((cl) => hash(cl.doc.getXmlFragment('default').toString())),
        vectors: clients.map((cl) => hash(Buffer.from(Y.encodeStateVector(cl.doc)))),
        lat,
      });
    } else if (m.t === 'close') {
      for (const cl of clients) cl.destroy();
      send({ t: 'closed' });
      setTimeout(() => process.exit(0), 200);
    }
  });
} else {
  // ── 부모: 페이지 만들고 자식 PROCS개에 나눠 준다 ──
  const PAGE = arg.PAGE ?? (await newPage(`NFR-02 ${new Date().toISOString()}`));
  await loadUsers(0, { indices: lt1Members(CLIENTS) }); // 토큰을 미리 받아 캐시 (자식이 동시에 로그인하지 않게)
  const self = fileURLToPath(import.meta.url);
  const kids = [];
  for (let p = 0; p < PROCS; p++) {
    const ids = Array.from({ length: CLIENTS }, (_, c) => c).filter((c) => c % PROCS === p);
    const child = fork(self, [
      ...process.argv.slice(2),
      'ROLE=child',
      `IDS=${ids.join(',')}`,
      `PAGE=${PAGE}`,
    ]);
    const inbox = [];
    const waiters = [];
    child.on('message', (m) => (waiters.length ? waiters.shift()(m) : inbox.push(m)));
    const recv = () =>
      inbox.length ? Promise.resolve(inbox.shift()) : new Promise((r) => waiters.push(r));
    kids.push({ child, recv });
    await recv().then((m) => (kids.at(-1).sync = m.sync)); // 차례로 연결 (티켓 한도)
  }
  console.log(
    `connected ${CLIENTS} in ${PROCS} procs (${URLS.join(', ')}), editing ${DURATION_S}s every ~${INTERVAL_MS}ms`,
  );
  const at = Date.now() + 1000;
  kids.forEach((k) => k.child.send({ t: 'go', at }));
  const sentMsgs = await Promise.all(kids.map((k) => k.recv()));
  const sent = sentMsgs.flatMap((m) => m.sent);
  const stoppedAt = now();
  kids.forEach((k) => k.child.send({ t: 'check', sent }));
  const checks = await Promise.all(kids.map((k) => k.recv()));
  const convergeMs = now() - stoppedAt;
  const lat = checks.flatMap((c) => c.lat);
  const texts = new Set(checks.flatMap((c) => c.texts));
  const vectors = new Set(checks.flatMap((c) => c.vectors));
  kids.forEach((k) => k.child.send({ t: 'close' }));
  await Promise.all(kids.map((k) => k.recv()));
  // 내구성: 전부 닫힌 뒤(마지막 연결이 끊기면 저장·언로드) DB에서 다시 연다
  await sleep(4000);
  const [u] = await loadUsers(0, { indices: lt1Members(1) });
  const fresh = await openDoc(u.token, PAGE, { url: URLS[0] });
  const persisted = markers(fresh.doc);
  const lostAfterReload = sent.filter((k) => !persisted.has(k)).length;
  fresh.destroy();
  const latency = summary(lat);
  saveResult('nfr02-collab-edit', {
    scenario: 'NFR-02 collab edit',
    page: PAGE,
    clients: CLIENTS,
    procs: PROCS,
    urls: URLS,
    durationS: DURATION_S,
    edits: sent.length,
    editsPerSec: Math.round((sent.length / DURATION_S) * 10) / 10,
    latencyMs: latency,
    deliveries: lat.length,
    expectedDeliveries: sent.length * (CLIENTS - 1),
    clientEventLoopP99Ms: Math.max(...sentMsgs.map((m) => m.loopP99)),
    converged: checks.every((c) => c.ok),
    convergeAfterStopMs: Math.round(convergeMs),
    identicalText: texts.size === 1,
    identicalStateVector: vectors.size === 1,
    lostAfterReload,
    syncMs: summary(kids.flatMap((k) => k.sync)),
    target: 'p95 ≤ 300ms, 유실 0, 수렴',
    pass:
      checks.every((c) => c.ok) &&
      texts.size === 1 &&
      lostAfterReload === 0 &&
      (latency.p95 ?? 1e9) <= 300,
  });
  process.exit(0);
}
