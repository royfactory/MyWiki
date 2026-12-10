/* global __ENV, __VU, open */
// NFR-03 이벤트 WebSocket 1,000 연결 (k6, grafana/k6 Docker). 연결 유지 + page.created 수신 지연
//   docker run --rm --network host -v $PWD/tests/load:/scripts -v /tmp/libro-load/data:/data -v /tmp/libro-load/results:/out \
//     -e VUS=1000 -e HOLD_S=120 grafana/k6:latest run /scripts/ws-events.js
// 토큰: /data/k6-tokens.json (node tests/load/prep/k6-tokens.mjs). 페이지 생성(제목 `LT|<ms>`)은 nfr03-collab.mjs가 2초마다
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';

const tokens = JSON.parse(open('/data/k6-tokens.json'));
const API = __ENV.API || 'http://127.0.0.1:4400/api/v1';
const GW = __ENV.GW || 'ws://127.0.0.1:4401/rt';
const VUS = Number(__ENV.VUS || 1000);
const RAMP_S = Number(__ENV.RAMP_S || 60);
const HOLD_S = Number(__ENV.HOLD_S || 120);

const delivery = new Trend('event_delivery_ms', true);
const ready = new Rate('ws_ready');
const received = new Counter('events_received');
const connectMs = new Trend('ws_connect_ready_ms', true);

export const options = {
  scenarios: {
    hold: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: `${RAMP_S + HOLD_S + 60}s`,
    },
  },
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'max', 'count'],
};

export default function () {
  const vu = __VU - 1;
  // 연결 시작을 RAMP_S 동안 고르게 흩는다
  const startDelay = (vu / VUS) * RAMP_S;
  const holdUntil = Date.now() + (RAMP_S - startDelay + HOLD_S) * 1000;
  const sleepUntil = Date.now() + startDelay * 1000;
  if (sleepUntil > Date.now()) sleep((sleepUntil - Date.now()) / 1000);
  const tok = tokens[vu % tokens.length];
  const t = http.post(`${API}/rt/tickets`, '{}', {
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
  });
  if (!check(t, { 'ticket 200': (r) => r.status === 200 })) {
    ready.add(false);
    return;
  }
  const ticket = t.json('ticket');
  const started = Date.now();
  let isReady = false;
  const res = ws.connect(
    `${GW}?ticket=${ticket}`,
    { headers: { Origin: 'http://localhost:5273' } },
    (socket) => {
      socket.on('message', (raw) => {
        const f = JSON.parse(raw);
        if (f.t === 'ping') socket.send('{"t":"pong"}');
        else if (f.t === 'ready' && !isReady) {
          isReady = true;
          ready.add(true);
          connectMs.add(Date.now() - started);
        } else if (f.t === 'ev' && f.type === 'page.created') {
          const m = /LT\|(\d+(?:\.\d+)?)/.exec((f.data && f.data.page && f.data.page.title) || '');
          if (m) {
            delivery.add(Date.now() - Number(m[1]));
            received.add(1);
          }
        }
      });
      socket.setTimeout(() => socket.close(), Math.max(1000, holdUntil - Date.now()));
    },
  );
  if (!isReady) ready.add(false);
  check(res, { 'ws 101': (r) => r && r.status === 101 });
}

export function handleSummary(data) {
  return {
    '/out/k6-ws-events.json': JSON.stringify(data, null, 2),
    stdout: JSON.stringify(
      Object.fromEntries(
        [
          'event_delivery_ms',
          'ws_ready',
          'events_received',
          'ws_connect_ready_ms',
          'ws_sessions',
          'checks',
        ].map((k) => [k, data.metrics[k] ? data.metrics[k].values : null]),
      ),
      null,
      2,
    ),
  };
}
