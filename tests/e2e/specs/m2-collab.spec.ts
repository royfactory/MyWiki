import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';
import {
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { body, saveStatus, stored, textOf } from '../support/editor';
import { expect, psql, test } from '../support/fixtures';
import { fragText, openDoc, openRt, sleep, typeInto, until } from '../support/realtime';
import { appendBlocks } from '../support/ydoc';

// M2: COL-02~07 · RT-01~10
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 최지원
let ed: Session; // 서지후(편집)
let viewer: Session; // 정혜진(보기)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('choi.jiwon');
  ed = await loginApi('seo.jihoo');
  viewer = await loginApi('jung.hyejin');
  ts = await createTeamspace(owner, {
    name: `QA COL ${uniq()}`,
    visibility: 'open',
    nonmemberRole: 'view',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [{ subjectType: 'user', subjectId: uid('seo.jihoo') }],
  });
});
test.afterAll(async () => {
  for (const s of [owner, ed, viewer]) await s?.dispose();
});
async function open(browser: Browser, handle: string, pageId: string) {
  const ctx = await browser.newContext({
    timezoneId: 'Asia/Seoul',
    locale: 'ko-KR',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await ctx.newPage();
  await loginUi(page, handle, `p/${pageId}`);
  await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
  return { ctx, page };
}

test.describe('COL-02 커서 · 프레즌스 · RT-10', () => {
  test('COL-02 다른 편집자 커서·이름표(사용자 색), 3초 뒤 흐려짐, 상단 아바타, 보기 권한자는 프레즌스만', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `프레즌스 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [{ type: 'paragraph', parts: ['프레즌스 본문 문장'] }]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('프레즌스'),
      10_000,
      'saved',
    );
    d.destroy();
    const A = await open(browser, 'choi.jiwon', p.id);
    const B = await open(browser, 'seo.jihoo', p.id);
    const V = await open(browser, 'jung.hyejin', p.id);
    await body(B.page).getByText('프레즌스 본문 문장').click();
    await B.page.keyboard.type('!');
    const label = body(A.page)
      .locator('.collaboration-carets__label')
      .filter({ hasText: '서지후' })
      .first();
    await expect(label).toBeVisible();
    const color = await label.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(color).not.toBe('rgba(0, 0, 0, 0)');
    // 사용자 ID로 고정 배정: 다시 그려도 같은 collab-N 클래스
    const cls = await body(A.page)
      .locator('.collaboration-carets__caret')
      .first()
      .getAttribute('class');
    test
      .info()
      .annotations.push({ type: 'note', description: `서지후 이름표 색 ${color} (${cls})` });
    const op0 = Number(await label.evaluate((el) => getComputedStyle(el).opacity));
    await sleep(3800);
    const op1 = Number(await label.evaluate((el) => getComputedStyle(el).opacity));
    expect(op1).toBeLessThan(op0);
    // 상단 아바타: 3명(보기 권한자 포함), 보기 권한자 커서는 없음
    const bar = A.page.getByRole('banner', { name: '상단 바' });
    await expect(bar.getByRole('button', { name: /서지후님 커서로 이동/ })).toBeVisible();
    await expect(
      bar
        .getByText(/정혜진/)
        .or(bar.getByRole('button', { name: /정혜진/ }))
        .or(bar.getByRole('img', { name: /정혜진/ }))
        .first(),
    ).toBeAttached();
    await expect(
      body(A.page).locator('[aria-hidden="true"]').filter({ hasText: '정혜진' }),
    ).toHaveCount(0);
    // RT-10 프레즌스는 저장하지 않는다
    expect(
      psql(
        `SELECT count(*) FROM information_schema.columns WHERE column_name ILIKE '%presence%' OR column_name ILIKE '%awareness%'`,
      ),
    ).toBe('0');
    for (const x of [A, B, V]) await x.ctx.close();
  });
});

test.describe('COL-03 재연결 · 오프라인', () => {
  test.describe.configure({ timeout: 150_000 });
  test('COL-03 오프라인 대기 표시 → 재연결 후 저장됨, 로컬 변경은 IndexedDB에 남아 새로 고친 뒤 병합', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `IDB ${uniq()}`);
    const A = await open(browser, 'choi.jiwon', p.id);
    await A.ctx.setOffline(true);
    await body(A.page).click();
    await A.page.keyboard.type('오프라인 보관 글');
    // Chromium 오프라인 흉내는 열린 WebSocket을 닫지 않는다 → 앱은 heartbeat로 끊김을 안다(약 30초)
    const o0 = Date.now();
    await expect(
      saveStatus(A.page)
        .getByText(/오프라인 — 변경 \d+개 대기/)
        .first(),
    ).toBeVisible({ timeout: 45_000 });
    test
      .info()
      .annotations.push({ type: 'metric', description: `오프라인 → 표시 ${Date.now() - o0}ms` });
    // 오프라인 그대로 새로 고침 → 서비스 워커가 없으면 페이지를 못 불러오므로, 온라인으로 바꾼 직후 서버보다 먼저 IndexedDB 내용이 보이는지 본다
    const idb = await A.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    test.info().annotations.push({ type: 'note', description: `IndexedDB: ${idb.join(',')}` });
    expect(idb.some((n) => n && n.includes(p.id))).toBe(true);
    await A.page.close();
    const page2 = await A.ctx.newPage();
    await A.ctx.setOffline(false);
    await page2.goto(`${process.env.LIBRO_E2E_BASE_URL ?? ''}p/${p.id}`);
    await expect(body(page2)).toContainText('오프라인 보관 글');
    await expect(saveStatus(page2).getByText('저장됨').first()).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => textOf(await stored(owner, p.id)), { timeout: 15_000 })
      .toContain('오프라인 보관 글');
    await A.ctx.close();
  });

  test('COL-03 오프라인 사이 권한을 잃으면 병합하지 않고 "권한이 바뀌어…" 안내와 복사', async ({
    browser,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `권한잃음 ${uniq()}`);
    const B = await open(browser, 'seo.jihoo', p.id);
    await B.ctx.setOffline(true);
    await body(B.page).click();
    await B.page.keyboard.type('병합되면 안 되는 글');
    await expect(
      saveStatus(B.page)
        .getByText(/오프라인/)
        .first(),
    ).toBeVisible({ timeout: 45_000 });
    await owner.call('DELETE', `/teamspaces/${ts.id}/members/${uid('seo.jihoo')}`); // 공개 팀스페이스 비멤버 → 보기
    try {
      await B.ctx.setOffline(false);
      // 보기로 내려간 안내("보기 권한으로 바뀌어…")와 함께 나올 수 있어 저장 실패 안내만 고른다
      await expect(
        B.page.getByText(/권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다/),
      ).toBeVisible({ timeout: 30_000 });
      await expect(B.page.getByRole('button', { name: '내용 복사' })).toBeVisible();
      await sleep(3000);
      expect(textOf(await stored(owner, p.id))).not.toContain('병합되면');
    } finally {
      await owner.call('POST', `/teamspaces/${ts.id}/members`, {
        members: [{ subjectType: 'user', subjectId: uid('seo.jihoo') }],
      });
      await B.ctx.close();
    }
  });
});

test.describe('COL-04 사용자별 실행 취소', () => {
  test('COL-04 Ctrl+Z는 내 변경만 되돌리고 다른 사람 변경은 그대로', async ({ browser }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `실행취소 ${uniq()}`);
    const A = await open(browser, 'choi.jiwon', p.id);
    await body(A.page).click();
    await A.page.keyboard.type('내글');
    const r = await openDoc(ed, p.id);
    await until(() => fragText(r.doc).includes('내글'), 5_000, 'sync');
    appendBlocks(r.doc, [{ type: 'paragraph', parts: ['남의글'] }]);
    await expect(body(A.page)).toContainText('남의글');
    await body(A.page).getByText('내글').click();
    await A.page.keyboard.press('Control+z');
    await expect(body(A.page)).not.toContainText('내글');
    await expect(body(A.page)).toContainText('남의글');
    r.destroy();
    await A.ctx.close();
  });
});

test.describe('COL-05 저장 · 내구성 · RT-09', () => {
  test('COL-05 변경은 2초 디바운스(계속 편집해도 최대 2초)로 저장, 마지막 연결이 닫히면 즉시 저장, 파생(멘션·링크·검색) 같은 트랜잭션', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `디바운스 ${uniq()}`);
    const target = await createPage(owner, { teamspaceId: ts.id }, `링크받음 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    const t0 = Date.now();
    let last = '';
    // 3초 동안 200ms마다 계속 입력해도 2초 상한으로 저장된다
    const typing = (async () => {
      for (let i = 0; i < 15; i++) {
        typeInto(d.doc, `${i},`);
        await sleep(200);
      }
    })();
    appendBlocks(d.doc, [
      { type: 'paragraph', parts: [{ mention: { kind: 'page', id: target.id } }] },
    ]);
    await until(
      async () => (last = textOf(await stored(owner, p.id))).includes('0,'),
      6_000,
      'first save',
    );
    const first = Date.now() - t0;
    await typing;
    test
      .info()
      .annotations.push({ type: 'metric', description: `계속 입력 중 첫 저장 ${first}ms` });
    expect(first).toBeLessThanOrEqual(2_000 + 800);
    // 파생: 백링크
    await until(
      async () => (await owner.call('GET', `/pages/${target.id}/backlinks`)).body.total === 1,
      6_000,
      'backlink',
    );
    // 닫으면 즉시 저장
    typeInto(d.doc, '닫기직전');
    const c0 = Date.now();
    d.destroy();
    await until(
      async () => textOf(await stored(owner, p.id)).includes('닫기직전'),
      3_000,
      'flush on close',
    );
    test
      .info()
      .annotations.push({ type: 'metric', description: `연결 종료 → 저장 ${Date.now() - c0}ms` });
    void last;
  });

  test('COL-05 RT-09 협업 서버 강제 종료 → 재시작 후 클라이언트가 다시 보내 유실 0', async () => {
    test.setTimeout(120_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `강제종료 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    typeInto(d.doc, '저장된 앞부분');
    await until(async () => textOf(await stored(owner, p.id)).includes('앞부분'), 6_000, 'saved');
    const state = process.env.LIBRO_E2E_STATE ?? '/tmp/libro-e2e-stack';
    const pid = Number(readFileSync(`${state}/collab.pid`, 'utf8'));
    typeInto(d.doc, ' 종료직전');
    process.kill(pid, 'SIGKILL');
    await sleep(500);
    typeInto(d.doc, ' 끊긴동안');
    const serverDir = fileURLToPath(new URL('../../../apps/server/', import.meta.url));
    const { openSync } = await import('node:fs');
    const child = spawn(process.execPath, ['dist/main.js', '--role=collab'], {
      cwd: serverDir,
      env: process.env,
      detached: true,
      stdio: ['ignore', openSync(`${state}/collab.log`, 'a'), openSync(`${state}/collab.log`, 'a')],
    });
    child.unref();
    writeFileSync(`${state}/collab.pid`, String(child.pid));
    // 재연결에는 새 티켓이 필요할 수 있다
    await until(
      async () => {
        try {
          return (await fetch(`http://127.0.0.1:${process.env.LIBRO_COLLAB_PORT ?? 4303}/readyz`))
            .ok;
        } catch {
          return false;
        }
      },
      30_000,
      'collab up',
    );
    const t = await owner.call('POST', '/collab/tickets', { pageId: p.id });
    (d.provider.configuration as any).token = t.body.ticket;
    await until(
      async () => {
        const txt = textOf(await stored(owner, p.id));
        return txt.includes('종료직전') && txt.includes('끊긴동안');
      },
      40_000,
      'resent after restart',
    );
    d.destroy();
  });
});

test.describe('COL-06 문서 크기', () => {
  test('COL-06 5MB 넘으면 경고, 10MB 넘으면 늘리는 변경 거부', async () => {
    test.setTimeout(180_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `큰문서 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    const chunk = 'ㄱ'.repeat(500_000); // 약 1.5MB(UTF-8)
    for (let i = 0; i < 4; i++) {
      appendBlocks(d.doc, [{ type: 'paragraph', parts: [chunk + i] }]);
      await sleep(1500);
    }
    await until(() => d.stateless.some((m) => m.type === 'doc.large'), 20_000, 'doc.large');
    for (let i = 4; i < 8 && !d.closed; i++) {
      appendBlocks(d.doc, [{ type: 'paragraph', parts: [chunk + i] }]);
      await sleep(1500);
    }
    await until(
      () => d.stateless.some((m) => m.type === 'doc.too_large') || d.closed !== null,
      30_000,
      'too large',
    );
    test.info().annotations.push({
      type: 'note',
      description: `stateless ${JSON.stringify(d.stateless.map((m) => m.type))} closed ${JSON.stringify(d.closed)}`,
    });
    await sleep(3000);
    const len = textOf(await stored(owner, p.id)).length;
    expect(len * 3).toBeLessThan(11 * 1024 * 1024);
    d.destroy();
  });
});

test.describe('COL-07 · RT-07 권한 변경 즉시 반영', () => {
  test('COL-07 보기로 내려가면 5초 안에 읽기 전용+안내, 권한이 없어지면 5초 안에 "접근 권한이 없습니다", 휴지통·잠금도', async ({
    browser,
  }) => {
    const closed = await createTeamspace(owner, {
      name: `권한반영 ${uniq()}`,
      visibility: 'closed',
      memberRole: 'edit',
    });
    await owner.call('POST', `/teamspaces/${closed.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('seo.jihoo') }],
    });
    const p = await createPage(owner, { teamspaceId: closed.id }, `내려감 ${uniq()}`);
    const B = await open(browser, 'seo.jihoo', p.id);
    await expect(body(B.page)).toHaveAttribute('contenteditable', 'true');
    let t0 = Date.now();
    await owner.call('PATCH', `/teamspaces/${closed.id}`, { memberRole: 'view' });
    await expect(body(B.page)).toHaveAttribute('contenteditable', 'false', { timeout: 5_000 });
    await expect(B.page.getByText('보기 권한으로 바뀌어 지금은 편집할 수 없습니다.')).toBeVisible();
    test.info().annotations.push({ type: 'metric', description: `edit→view ${Date.now() - t0}ms` });
    t0 = Date.now();
    await owner.call('DELETE', `/teamspaces/${closed.id}/members/${uid('seo.jihoo')}`);
    const gone = await expect(
      B.page.getByRole('heading', {
        name: /접근 권한이 없습니다|페이지가 없거나 접근 권한이 없습니다/,
      }),
    )
      .toBeVisible({ timeout: 5_000 })
      .then(
        () => true,
        () => false,
      );
    test.info().annotations.push({
      type: 'note',
      description: `권한 없음 5초 뒤 화면: ${(await B.page.getByRole('main').innerText()).slice(0, 200)}`,
    });
    if (!gone) {
      const late = await expect(
        B.page.getByRole('heading', {
          name: /접근 권한이 없습니다|페이지가 없거나 접근 권한이 없습니다/,
        }),
      )
        .toBeVisible({ timeout: 30_000 })
        .then(
          () => Date.now() - t0,
          () => -1,
        );
      test.info().annotations.push({
        type: 'metric',
        description: `권한 없음 화면까지 ${late}ms(-1=35초 안에 안 바뀜)`,
      });
    }
    expect(gone).toBe(true);
    await expect(B.page.getByRole('main')).not.toContainText(p.title);
    test.info().annotations.push({ type: 'metric', description: `권한 없음 ${Date.now() - t0}ms` });
    await B.ctx.close();
    // 잠금·휴지통
    await owner.call('PATCH', `/teamspaces/${closed.id}`, { memberRole: 'edit' });
    await owner.call('POST', `/teamspaces/${closed.id}/members`, {
      members: [{ subjectType: 'user', subjectId: uid('seo.jihoo') }],
    });
    const C = await open(browser, 'seo.jihoo', p.id);
    await owner.call('PATCH', `/pages/${p.id}`, { locked: true });
    await expect(body(C.page)).toHaveAttribute('contenteditable', 'false', { timeout: 5_000 });
    await owner.call('PATCH', `/pages/${p.id}`, { locked: false });
    await owner.call('DELETE', `/pages/${p.id}`);
    await expect(C.page.getByText(/휴지통|접근 권한이 없습니다/).first()).toBeVisible({
      timeout: 5_000,
    });
    // 편집 권한자에게 휴지통 페이지는 없는 페이지 화면이라 편집기 자체가 없을 수 있다 → 편집 가능한 영역이 남아 있지 않은지만 본다
    await expect(C.page.locator('[contenteditable=true]')).toHaveCount(0);
    await C.ctx.close();
  });
});

test.describe('RT-01~10 실시간 규칙', () => {
  test('RT-01 본문·제목은 공동 편집으로만, REST 쓰기 후 이벤트로 받는다 · RT-03 seq 단조 증가·커서 이어받기 · RT-04 권한 필터', async () => {
    const rt = await openRt(ed);
    const p = await createPage(owner, { teamspaceId: ts.id }, `RT ${uniq()}`);
    expect(
      (await owner.call('PATCH', `/pages/${p.id}`, { title: '바꿀수없음' } as any)).status,
    ).toBe(400);
    await owner.call('PATCH', `/pages/${p.id}`, { icon: { type: 'emoji', value: '🧪' } });
    await until(
      () => rt.events.filter((e) => JSON.stringify(e).includes(p.id)).length >= 2,
      5_000,
      'events',
    );
    const seqs = rt.events.map((e) => e.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(new Set(seqs).size).toBe(seqs.length);
    rt.close();
    // 커서 간격이 1만 건을 넘으면 resync_required
    const last = rt.frames.find((f) => f.t === 'ready').seq as number;
    psql(`UPDATE workspace_event_counters SET seq = seq + 20000`);
    const rt2 = await openRt(ed, last);
    test.info().annotations.push({
      type: 'note',
      description: `간격 큰 재연결 프레임: ${JSON.stringify(rt2.frames.map((f) => f.t))}`,
    });
    expect(rt2.frames.some((f) => f.t === 'resync_required')).toBe(true);
    rt2.close();
  });

  test('RT-02 탭당 공동 편집 연결 상한·사용자당 연결 상한(ADM-05 50) · RT-06 heartbeat 30초', async () => {
    test.setTimeout(120_000);
    const rt = await openRt(ed);
    const hello = rt.frames.find((f) => f.t === 'hello');
    expect(hello.heartbeatMs).toBe(30_000);
    rt.close();
    const p = await createPage(owner, { teamspaceId: ts.id }, `연결상한 ${uniq()}`);
    const docs: any[] = [];
    let rejected: string | null = null;
    for (let i = 0; i < 55 && !rejected; i++) {
      const d = await openDoc(ed, p.id, { waitSync: false });
      docs.push(d);
      await until(
        () => d.provider.isSynced || d.authFailed !== null || d.closed !== null,
        8_000,
        `doc ${i}`,
      ).catch(() => {});
      if (d.authFailed || d.closed)
        rejected = `${i + 1}번째: ${d.authFailed ?? JSON.stringify(d.closed)}`;
    }
    test
      .info()
      .annotations.push({ type: 'metric', description: `공동 편집 연결 거부: ${rejected}` });
    expect(rejected).toMatch(/^5[01]번째/);
    for (const d of docs) d.destroy();
  });

  test('RT-05 연결이 끊긴 지 3초 넘으면 "연결 중…" 표시, 다시 연결된다', async ({ browser }) => {
    test.setTimeout(150_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `재연결표시 ${uniq()}`);
    const A = await open(browser, 'choi.jiwon', p.id);
    await A.ctx.setOffline(true);
    const t0 = Date.now();
    await expect(A.page.getByText(/연결 중…|오프라인/).first()).toBeVisible({ timeout: 45_000 });
    test.info().annotations.push({
      type: 'metric',
      description: `끊김 → 표시 ${Date.now() - t0}ms (navigator.onLine=false 즉시)`,
    });
    await A.ctx.setOffline(false);
    await expect(saveStatus(A.page).getByText('저장됨').first()).toBeVisible({ timeout: 40_000 });
    await A.ctx.close();
  });

  test('RT-08 공동 편집 서버 2대: 다른 인스턴스에 붙은 클라이언트끼리 Redis로 동기화', async () => {
    test.setTimeout(90_000);
    const serverDir = fileURLToPath(new URL('../../../apps/server/', import.meta.url));
    const second = spawn(process.execPath, ['dist/main.js', '--role=collab'], {
      cwd: serverDir,
      env: {
        ...process.env,
        LIBRO_COLLAB_PORT: '4323',
        LIBRO_COLLAB_INTERNAL_PORT: '4333',
        LIBRO_COLLAB_INTERNAL_URL: 'http://127.0.0.1:4333',
      },
      stdio: 'ignore',
    });
    try {
      await until(
        async () => {
          try {
            return (await fetch('http://127.0.0.1:4323/readyz')).ok;
          } catch {
            return false;
          }
        },
        30_000,
        'collab2',
      );
      const p = await createPage(owner, { teamspaceId: ts.id }, `다중인스턴스 ${uniq()}`);
      const a = await openDoc(owner, p.id);
      const { HocuspocusProvider } = await import('@hocuspocus/provider');
      const Y = await import('yjs');
      const WS = (await import('ws')).default;
      const t = await ed.call('POST', '/collab/tickets', { pageId: p.id });
      const doc = new Y.Doc();
      class O extends WS {
        constructor(u: string, pr?: any) {
          super(u, pr, { origin: new URL(process.env.LIBRO_E2E_BASE_URL!).origin });
        }
      }
      const b = new HocuspocusProvider({
        url: 'ws://127.0.0.1:4323/collab',
        name: t.body.documentName,
        token: t.body.ticket,
        document: doc,
        WebSocketPolyfill: O,
      } as any);
      await until(() => b.isSynced, 10_000, 'b sync');
      typeInto(a.doc, '인스턴스A');
      await until(() => fragText(doc).includes('인스턴스A'), 5_000, 'A→B');
      (doc.getXmlFragment('default').get(0) as any).get(0).insert(0, '인스턴스B ');
      await until(() => fragText(a.doc).includes('인스턴스B'), 5_000, 'B→A');
      b.destroy();
      a.destroy();
    } finally {
      second.kill('SIGTERM');
    }
  });
});
