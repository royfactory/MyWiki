// NFR-06·02 §4 "협업 서버 장애 시 마지막 저장 시점에서 2초 이내 손실" — 클라이언트도 다시 보내지 못하는 최악의 경우
//   node tests/load/chaos/loss-window.mjs [EDIT_MS=100] (run-case.sh collab-kill-window가 편집 중 collab을 SIGKILL)
// 클라이언트 하나가 EDIT_MS마다 표식을 넣다가 연결이 끊기는 순간 문서를 버린다(탭을 닫은 것과 같음 — 재전송 없음).
// collab이 다시 뜨면 새로 열어 DB에 남은 마지막 표식과 마지막으로 보낸 표식의 시각 차이 = 손실 구간
import {
  appendMarker,
  loadUsers,
  lt1Members,
  markers,
  newPage,
  now,
  openDoc,
  saveResult,
  sleep,
} from '../lib/common.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const EDIT_MS = Number(arg.EDIT_MS ?? 100);
const PAGE = await newPage(`손실 구간 ${new Date().toISOString()}`);
const [u] = await loadUsers(0, { indices: lt1Members(1, 45) });
const d = await openDoc(u.token, PAGE);
const sentAt = new Map();
let down = false;
d.socket.on('disconnect', () => (down = true));
d.socket.on('close', () => (down = true));
console.log('editing (kill collab now)');
for (let seq = 0; !down && seq < 100_000; seq++) {
  appendMarker(d.doc, 0, seq);
  sentAt.set(`0|${seq}`, now());
  await sleep(EDIT_MS);
}
const lastSent = Math.max(...sentAt.values());
d.destroy(); // 재전송 없이 버린다
console.log('collab down — waiting for restart');
let fresh = null;
for (let i = 0; i < 120 && !fresh; i++) {
  try {
    fresh = await openDoc(u.token, PAGE, { timeoutMs: 3000 });
  } catch {
    await sleep(1000);
  }
}
const got = fresh ? markers(fresh.doc) : new Set();
fresh?.destroy();
const kept = [...sentAt.keys()].filter((k) => got.has(k));
const lastKept = kept.length ? Math.max(...kept.map((k) => sentAt.get(k))) : null;
saveResult('chaos-collab-kill-window', {
  scenario: 'chaos collab SIGKILL, client does not resend',
  editIntervalMs: EDIT_MS,
  sent: sentAt.size,
  persisted: kept.length,
  lost: sentAt.size - kept.length,
  lossWindowMs: lastKept === null ? null : Math.round(lastSent - lastKept),
  target: '≤ 2,000ms (02 §4 내구성)',
  pass: lastKept !== null && lastSent - lastKept <= 2000,
});
process.exit(0);
