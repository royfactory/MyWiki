// NFR-01 페이지 열기 · NFR-04 검색 · NFR-05 DB 표 — 서버 응답 시간 (부하 인스턴스, 30만 페이지)
//   node tests/load/nfr-api.mjs [N=200] [CONC=8]
// NFR-01: 블록 300개 페이지 GET /pages/:id + 공동 편집 연결·동기화(병렬, 웹 첫 화면과 같은 순서) — 서버 몫만(브라우저 그리기 제외)
// NFR-04: 빠른 검색 GET /search/quick · 전체 검색 POST /search (업무 용어 1~2단어, 사용자 여러 명)
// NFR-05: 행 5,000 DB POST /databases/:id/query 첫 쪽(100행) · 정렬 · 필터+정렬
import { api, fixtures, loadUsers, now, openDoc, saveResult, summary } from './lib/common.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const N = Number(arg.N ?? 200);
const CONC = Number(arg.CONC ?? 8);
const fx = fixtures();
let users = await loadUsers(40);
const ONLY = arg.ONLY ? arg.ONLY.split(',') : null;
const WORDS = [
  '오더',
  '바이어',
  '선적',
  '원단',
  '봉제',
  '품질',
  '납기',
  '샘플',
  '단가',
  '견적',
  '회의록',
  '생산',
  '베트남',
  '인도네시아',
  '컨테이너',
  '통관',
  '인보이스',
  '니트',
  '데님',
  '자켓',
  '예산',
  '결재',
  '보안',
  '협력사',
  '발주',
];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

/** n번을 동시 conc개로 실행하고 ms 목록 */
async function bench(n, conc, fn) {
  users = await loadUsers(40); // 12분 지난 토큰은 다시 받는다
  const ms = [];
  let i = 0;
  let errors = 0;
  await Promise.all(
    Array.from({ length: conc }, async () => {
      while (i < n) {
        const k = i++;
        const t = now();
        try {
          await fn(k);
          ms.push(now() - t);
        } catch (err) {
          errors++;
          if (errors < 3) console.error(String(err));
        }
      }
    }),
  );
  return { ...summary(ms), errors };
}
/** RATE(초당 요청)를 주면 열린 부하: 응답을 기다리지 않고 일정 간격으로 보낸다 (동시 접속 사용자가 가끔 검색하는 모양) */
async function openLoop(n, rps, fn) {
  users = await loadUsers(40);
  const ms = [];
  let errors = 0;
  const pending = [];
  for (let k = 0; k < n; k++) {
    const t = now();
    pending.push(
      fn(k).then(
        () => ms.push(now() - t),
        () => errors++,
      ),
    );
    await new Promise((r) => setTimeout(r, 1000 / rps));
  }
  await Promise.all(pending);
  return { ...summary(ms), errors, rps };
}
const RATE = arg.RATE ? Number(arg.RATE) : null;
async function timed(name, n, conc, fn) {
  if (ONLY && !ONLY.some((o) => name.startsWith(o))) return undefined;
  const t = Date.now();
  const r = RATE ? await openLoop(n, RATE, fn) : await bench(n, conc, fn);
  console.log(name, JSON.stringify(r), `${((Date.now() - t) / 1000).toFixed(1)}s`);
  return r;
}
const ok = (r, what) => {
  if (r.status >= 400)
    throw new Error(`${what} ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r;
};

// 준비 운동 (JIT·연결 풀)
for (let k = 0; k < 20; k++) {
  await api(users[k % 40].token, 'GET', `/search/quick?q=${encodeURIComponent(pick(WORDS))}`);
  await api(users[k % 40].token, 'GET', `/pages/${fx.bigPage}`);
}

const out = { scenario: 'NFR-01·04·05 API', n: N, concurrency: CONC };

out.nfr01_getPage = await timed('nfr01_getPage', N, CONC, (k) =>
  ok(api(users[k % 40].token, 'GET', `/pages/${fx.bigPage}`), 'page').then((r) => r),
);
out.nfr01_collabSync = await timed('nfr01_collabSync', Math.min(N, 100), 4, async (k) => {
  const d = await openDoc(users[k % 40].token, fx.bigPage);
  d.destroy();
});
// 첫 화면 = REST와 공동 편집 동기화를 함께 시작해 둘 다 끝날 때까지
out.nfr01_openPageParallel = await timed(
  'nfr01_openPageParallel',
  Math.min(N, 100),
  4,
  async (k) => {
    const u = users[k % 40].token;
    await Promise.all([
      ok(await api(u, 'GET', `/pages/${fx.bigPage}`), 'page'),
      openDoc(u, fx.bigPage).then((d) => d.destroy()),
    ]);
  },
);
const big = await api(users[0].token, 'GET', `/pages/${fx.bigPage}`);
out.nfr01_pageBytes = JSON.stringify(big.body).length;

out.nfr04_quick = await timed('nfr04_quick', N, CONC, (k) =>
  api(users[k % 40].token, 'GET', `/search/quick?q=${encodeURIComponent(pick(WORDS))}`).then((r) =>
    ok(r, 'quick'),
  ),
);
out.nfr04_quick2words = await timed('nfr04_quick2words', N, CONC, (k) =>
  api(
    users[k % 40].token,
    'GET',
    `/search/quick?q=${encodeURIComponent(`${pick(WORDS)} ${pick(WORDS)}`)}`,
  ).then((r) => ok(r, 'quick2')),
);
out.nfr04_full = await timed('nfr04_full', N, CONC, (k) =>
  api(users[k % 40].token, 'POST', '/search', { q: pick(WORDS) }).then((r) => ok(r, 'search')),
);
out.nfr04_full2words = await timed('nfr04_full2words', N, CONC, (k) =>
  api(users[k % 40].token, 'POST', '/search', { q: `${pick(WORDS)} ${pick(WORDS)}` }).then((r) =>
    ok(r, 'search2'),
  ),
);
const sample = await api(users[0].token, 'POST', '/search', { q: '오더' });
out.nfr04_sampleHits = sample.body?.items?.length ?? null;

const P = fx.db.properties;
const query = (overrides) => (k) =>
  api(users[k % 40].token, 'POST', `/databases/${fx.db.id}/query`, {
    viewId: fx.db.viewId,
    ...(overrides ? { overrides } : {}),
  }).then((r) => ok(r, 'query'));
const first = await api(users[0].token, 'POST', `/databases/${fx.db.id}/query`, {
  viewId: fx.db.viewId,
});
out.nfr05_total = first.body?.total;
out.nfr05_firstPageRows = first.body?.rows?.length;
out.nfr05_firstPage = await timed('nfr05_firstPage', N, CONC, query());
out.nfr05_sorted = await timed(
  'nfr05_sorted',
  N,
  CONC,
  query({ sorts: [{ propertyId: P['수량'].id, dir: 'desc' }] }),
);
out.nfr05_filterSort = await timed(
  'nfr05_filterSort',
  N,
  CONC,
  query({
    filter: {
      op: 'and',
      conditions: [{ propertyId: P['메모'].id, operator: 'contains', value: '1' }],
    },
    sorts: [{ propertyId: P['납기'].id, dir: 'asc' }],
  }),
);
out.nfr05_scroll = await timed('nfr05_scroll', 50, 4, async (k) => {
  // 가상 스크롤: 커서로 10쪽 이어 읽기 중 한 쪽
  let cursor;
  for (let p = 0; p <= k % 10; p++) {
    const r = ok(
      await api(users[k % 40].token, 'POST', `/databases/${fx.db.id}/query`, {
        viewId: fx.db.viewId,
        cursor,
        withSummary: false,
      }),
      'scroll',
    );
    cursor = r.body.nextCursor;
  }
});

out.targets = {
  nfr01: '첫 화면 p95 ≤ 800ms (서버 몫)',
  nfr04: '빠른 검색 p95 ≤ 300ms, 전체 p95 ≤ 1,000ms',
  nfr05: '첫 화면 p95 ≤ 1,000ms',
};
saveResult('nfr-api', out);
process.exit(0);
