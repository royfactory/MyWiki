// 측정용 고정 데이터 (부하 인스턴스 API로): 300블록 페이지(NFR-01), 행 5,000 DB(NFR-05), 공동 편집 페이지(NFR-02·장애),
// 연결 시험용 페이지 200개(NFR-03). 결과: /tmp/libro-load/data/fixtures.json
//   node tests/load/prep/fixtures.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, DATA, internalCommand, login } from '../lib/common.mjs';

const admin = await login('admin@sae-a.test', 1);
const ts = await api(admin.token, 'GET', '/teamspaces');
const lt = ts.body.items
  .filter((t) => t.name.startsWith('LT-'))
  .sort((a, b) => a.name.localeCompare(b.name));
if (lt.length !== 20) throw new Error(`LT 팀스페이스 ${lt.length}개 (bulk-seed 먼저)`);
const LT1 = lt[0].id;

async function page(title) {
  const r = await api(admin.token, 'POST', '/pages', { teamspaceId: LT1, title });
  if (r.status !== 201) throw new Error(`page ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.page.id;
}

// ── NFR-01 블록 300개 (제목·문단·목록·할 일·코드·인용·콜아웃·표 섞음) ──
const text = (t) => [{ type: 'text', text: t }];
const blocks = [];
for (let i = 0; blocks.length < 300; i++) {
  const k = i % 10;
  if (k === 0)
    blocks.push({
      type: 'heading',
      attrs: { level: 1 + (i % 3) },
      content: text(`절 ${i} 생산 일정 점검`),
    });
  else if (k === 5)
    blocks.push({
      type: 'bulletList',
      content: [1, 2, 3].map((n) => ({
        type: 'listItem',
        content: [{ type: 'paragraph', content: text(`항목 ${i}-${n} 원단 입고 확인`) }],
      })),
    });
  else if (k === 7)
    blocks.push({
      type: 'codeBlock',
      attrs: { language: 'sql' },
      content: text(`SELECT * FROM orders WHERE id = ${i};`),
    });
  else if (k === 8)
    blocks.push({
      type: 'callout',
      attrs: { icon: '💡' },
      content: [{ type: 'paragraph', content: text(`주의 ${i}: 선적 서류 마감 전 확인`) }],
    });
  else if (k === 9 && i % 30 === 9)
    blocks.push({
      type: 'table',
      content: [0, 1, 2].map((r) => ({
        type: 'tableRow',
        content: [0, 1, 2].map((c) => ({
          type: r ? 'tableCell' : 'tableHeader',
          content: [{ type: 'paragraph', content: text(`${r}:${c}`) }],
        })),
      })),
    });
  else
    blocks.push({
      type: 'paragraph',
      content: text(
        `문단 ${i}. 바이어 오더 ${1000 + i}번의 납기와 단가, 봉제 공장 라인 배정, 품질 검사 일정을 정리합니다. `.repeat(
          2,
        ),
      ),
    });
}
const bigPage = await page('NFR-01 블록 300개');
await internalCommand(bigPage, {
  type: 'replace_content',
  payload: { contentJson: { type: 'doc', content: blocks } },
  actorId: admin.userId,
  reason: 'template',
});

// ── NFR-05 행 5,000 DB (CSV 가져오기, 1만 행 이하라 바로 만든다) ──
const statuses = ['대기', '진행', '완료', '보류'];
const rows = ['이름,상태,수량,납기,메모,완료'];
for (let i = 1; i <= 5000; i++)
  rows.push(
    `오더 ${i},${statuses[i % 4]},${(i * 37) % 1000},2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')},메모 ${i % 97},${i % 3 === 0}`,
  );
const up = await api(admin.token, 'POST', '/databases/csv-uploads', rows.join('\n'), {
  'content-type': 'text/csv',
});
if (up.status !== 201 && up.status !== 200)
  throw new Error(`csv upload ${up.status} ${JSON.stringify(up.body)}`);
const types = { 1: 'select', 2: 'number', 3: 'date', 4: 'text', 5: 'checkbox' };
const imp = await api(admin.token, 'POST', '/databases/import', {
  teamspaceId: LT1,
  uploadId: up.body.uploadId,
  title: 'NFR-05 오더 5,000',
  titleIndex: 0,
  columns: Object.entries(types).map(([index, type]) => ({
    index: Number(index),
    name: up.body.columns[index].name,
    type,
  })),
});
if (imp.body?.mode !== 'done')
  throw new Error(`csv import ${imp.status} ${JSON.stringify(imp.body)}`);
const db = await api(admin.token, 'GET', `/databases/${imp.body.databaseId}`);
const dbInfo = {
  id: imp.body.databaseId,
  viewId: db.body.views[0].id,
  properties: Object.fromEntries(
    db.body.properties.map((p) => [p.name, { id: p.id, type: p.type }]),
  ),
};

// ── NFR-02·장애 공동 편집 페이지 ──
const editPage = await page('NFR-02 공동 편집');
const chaosPages = [];
for (let i = 0; i < 6; i++) chaosPages.push(await page(`장애 시험 ${i + 1}`));

// ── NFR-03 연결용 페이지 200개 (LT-01~20 각 10개, 시드 페이지) ──
const connPages = [];
for (const t of lt) {
  const tree = await api(admin.token, 'GET', `/teamspaces/${t.id}/tree`);
  connPages.push(...tree.body.items.slice(0, 10).map((p) => p.id));
}

const out = {
  bigPage,
  db: dbInfo,
  editPage,
  chaosPages,
  connPages,
  teamspaces: lt.map((t) => t.id),
  adminId: admin.userId,
};
writeFileSync(join(DATA, 'fixtures.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ ...out, connPages: connPages.length }, null, 2));
