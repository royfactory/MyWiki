import type { Browser, Page } from '@playwright/test';
import { createPage, loginApi, loginUi, teamspaceByName, uniq, type Session } from '../support/api';
import { body, stored, textOf } from '../support/editor';
import { expect, test } from '../support/fixtures';
import { fragText, openDoc, openRt, sleep, typeInto, until } from '../support/realtime';

// COL-01 동시 편집 (+ 재연결·오프라인·중복 수신 시나리오)
let park: Session; // 생산관리 소유자
let choi: Session; // 생산관리 멤버(edit)
let kang: Session; // 비멤버(view)
let ts: { id: string };
test.beforeAll(async () => {
  park = await loginApi('park.minsu');
  choi = await loginApi('choi.jiwon');
  kang = await loginApi('kang.dongwook');
  ts = await teamspaceByName(park, '생산관리');
});
test.afterAll(async () => {
  for (const x of [park, choi, kang]) await x?.dispose();
});

/** 본문 글자(원격 커서 이름표 aria-hidden 제외) */
const docText = (page: Page) =>
  body(page).evaluate((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return Array.from(c.querySelectorAll('p, h1, h2, h3, li'))
      .map((n) => n.textContent ?? '')
      .join('\n')
      .trim();
  });
const titleText = (page: Page) =>
  page.getByRole('textbox', { name: '페이지 제목' }).evaluate((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    return (c.textContent ?? '').trim();
  });

async function twoEditors(browser: Browser, pageId: string) {
  const mk = async (handle: string) => {
    const ctx = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    const page = await ctx.newPage();
    await loginUi(page, handle, `p/${pageId}`);
    await expect(body(page)).toHaveAttribute('contenteditable', 'true');
    await expect(page.getByRole('banner', { name: '상단 바' }).getByText('저장됨')).toBeVisible();
    return { ctx, page };
  };
  return Promise.all([mk('park.minsu'), mk('choi.jiwon')]);
}

test.describe('COL-01 동시 편집', () => {
  test('COL-01 두 브라우저가 같은 블록을 동시에 고치면 같은 결과로 수렴한다', async ({
    browser,
  }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `동시편집 ${uniq()}`);
    const [a, b] = await twoEditors(browser, p.id);
    await body(a.page).click();
    await a.page.keyboard.type('공통 문장 ');
    await expect(body(b.page)).toContainText('공통 문장');
    // 같은 문단 끝에 동시에 입력
    await body(b.page).locator('p').first().click();
    await b.page.keyboard.press('End');
    await Promise.all([
      a.page.keyboard.type('[가나다]', { delay: 15 }),
      b.page.keyboard.type('[ABC]', { delay: 15 }),
    ]);
    await expect
      .poll(async () => (await docText(a.page)) === (await docText(b.page)), { timeout: 10_000 })
      .toBe(true);
    const final = await docText(a.page);
    test
      .info()
      .annotations.push({ type: 'note', description: `수렴 결과: ${JSON.stringify(final)}` });
    await expect
      .poll(async () => textOf(await stored(park, p.id)).trim(), { timeout: 10_000 })
      .toBe(final.replace(/\n+/g, ''));
    // 두 사람 글자가 모두 들어갔다(순서 보존은 아래 별도 테스트)
    for (const ch of '[ABC][가나다]') expect(final).toContain(ch);
    expect(final.length).toBe('공통 문장 '.length + '[ABC][가나다]'.length);
    await a.ctx.close();
    await b.ctx.close();
  });

  test('COL-01 같은 위치에 동시에 입력해도 각자 입력한 글자 순서가 유지된다(의도 보존)', async ({
    browser,
  }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `의도보존 ${uniq()}`);
    const [a, b] = await twoEditors(browser, p.id);
    await body(a.page).click();
    await a.page.keyboard.type('기준 ');
    await expect(body(b.page)).toContainText('기준');
    await body(b.page).locator('p').first().click();
    await b.page.keyboard.press('End');
    await Promise.all([
      a.page.keyboard.type('[가나다]', { delay: 60 }),
      b.page.keyboard.type('[ABC]', { delay: 60 }),
    ]);
    await expect
      .poll(async () => (await docText(a.page)) === (await docText(b.page)), { timeout: 10_000 })
      .toBe(true);
    const final = await docText(a.page);
    test.info().annotations.push({ type: 'note', description: `결과: ${JSON.stringify(final)}` });
    expect(final).toContain('[ABC]');
    expect(final).toContain('[가나다]');
    await a.ctx.close();
    await b.ctx.close();
  });

  test('COL-01 제목도 공동 편집 대상이다(동시에 고쳐도 수렴, PAGE-02)', async ({ browser }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, '제목');
    const [a, b] = await twoEditors(browser, p.id);
    const ta = a.page.getByRole('textbox', { name: '페이지 제목' });
    const tb = b.page.getByRole('textbox', { name: '페이지 제목' });
    await ta.click();
    await a.page.keyboard.press('End');
    await tb.click();
    await b.page.keyboard.press('End');
    await Promise.all([
      a.page.keyboard.type('-A', { delay: 20 }),
      b.page.keyboard.type('-B', { delay: 20 }),
    ]);
    await expect
      .poll(async () => (await titleText(a.page)) === (await titleText(b.page)), {
        timeout: 10_000,
      })
      .toBe(true);
    const t = await titleText(a.page);
    test.info().annotations.push({ type: 'note', description: `제목 수렴: ${JSON.stringify(t)}` });
    expect([...t].sort().join('')).toBe([...'제목-A-B'].sort().join(''));
    await expect.poll(async () => (await park.call('GET', `/pages/${p.id}`)).body.title).toBe(t);
    await a.ctx.close();
    await b.ctx.close();
  });

  test('COL-01 편집 미만 권한자는 읽기 전용, 읽기 전용 연결이 보낸 변경은 서버가 버리고 연결을 끊는다', async ({
    page,
  }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `읽기전용 ${uniq()}`);
    const w = await openDoc(park, p.id);
    typeInto(w.doc, '원래 내용');
    await until(async () => textOf(await stored(park, p.id)).includes('원래 내용'), 8_000, 'saved');
    // 화면: 보기 권한자
    await loginUi(page, 'kang.dongwook', `p/${p.id}`);
    await expect(body(page)).toHaveAttribute('contenteditable', 'false');
    await expect(page.getByText('보기 권한만 있습니다.')).toBeVisible();
    // 프로토콜: view 티켓으로 연결해 변경을 보낸다
    const r = await openDoc(kang, p.id);
    expect(r.readOnly).toBe(true);
    typeInto(r.doc, ' 침입');
    await until(() => r.closed !== null, 5_000, 'readonly violation close');
    test
      .info()
      .annotations.push({ type: 'note', description: `close ${JSON.stringify(r.closed)}` });
    await sleep(2500); // 저장 디바운스(2초)보다 길게 기다려 반영되지 않았는지 본다
    expect(textOf(await stored(park, p.id))).not.toContain('침입');
    expect(fragText(w.doc)).not.toContain('침입');
    r.destroy();
    w.destroy();
  });

  test('COL-01 다른 사용자의 변경이 반영되는 시간 p95 (Node 클라이언트 2개, 50회 — 부하 테스트 아님)', async () => {
    const p = await createPage(park, { teamspaceId: ts.id }, `지연 ${uniq()}`);
    const a = await openDoc(park, p.id);
    const b = await openDoc(choi, p.id);
    typeInto(a.doc, 'x');
    await until(() => fragText(b.doc).includes('x'), 5_000, 'warm');
    const lat: number[] = [];
    for (let i = 0; i < 50; i++) {
      const mark = `<${i}>`;
      const t0 = performance.now();
      typeInto(a.doc, mark);
      await until(() => fragText(b.doc).includes(mark), 5_000, `mark ${i}`);
      lat.push(performance.now() - t0);
      await sleep(20);
    }
    lat.sort((x, y) => x - y);
    const p95 = lat[Math.ceil(lat.length * 0.95) - 1]!;
    test.info().annotations.push({
      type: 'metric',
      description: `원격 반영 p50 ${lat[24]!.toFixed(1)}ms · p95 ${p95.toFixed(1)}ms · max ${lat[49]!.toFixed(1)}ms`,
    });
    expect(p95).toBeLessThan(300);
    a.destroy();
    b.destroy();
  });

  test('COL-01 오프라인 편집 후 다시 연결하면 병합된다(두 브라우저)', async ({ browser }) => {
    const p = await createPage(park, { teamspaceId: ts.id }, `오프라인병합 ${uniq()}`);
    const [a, b] = await twoEditors(browser, p.id);
    await body(a.page).click();
    await a.page.keyboard.type('기준');
    await expect(body(b.page)).toContainText('기준');
    await b.ctx.setOffline(true);
    await body(b.page).locator('p').first().click();
    await b.page.keyboard.press('End');
    await b.page.keyboard.type(' 오프라인B');
    await a.page.keyboard.press('End');
    await a.page.keyboard.type(' 온라인A');
    await expect(body(b.page)).not.toContainText('온라인A');
    await b.ctx.setOffline(false);
    await expect
      .poll(async () => (await docText(a.page)) === (await docText(b.page)), { timeout: 30_000 })
      .toBe(true);
    test.info().annotations.push({
      type: 'note',
      description: `오프라인 병합: ${JSON.stringify(await docText(a.page))}`,
    });
    for (const t of ['오프라인B', '온라인A']) await expect(body(a.page)).toContainText(t);
    await a.ctx.close();
    await b.ctx.close();
  });

  test('COL-01 연결이 끊긴 동안 놓친 업데이트를 재연결 후 받고, 같은 업데이트를 두 번 받아도 한 번만 반영된다', async () => {
    const p = await createPage(park, { teamspaceId: ts.id }, `재연결 ${uniq()}`);
    const a = await openDoc(park, p.id);
    const b = await openDoc(choi, p.id);
    typeInto(a.doc, '시작');
    await until(() => fragText(b.doc).includes('시작'), 5_000, 'sync');
    b.provider.disconnect();
    typeInto(a.doc, '-놓친1');
    typeInto(a.doc, '-놓친2');
    await sleep(300);
    expect(fragText(b.doc)).not.toContain('놓친1');
    // 새 티켓으로 다시 연결
    const t = await choi.call('POST', '/collab/tickets', { pageId: p.id });
    (b.provider.configuration as any).token = t.body.ticket;
    await b.provider.connect();
    await until(() => fragText(b.doc).includes('놓친2'), 8_000, 'catch up');
    // 중복 수신: 같은 상태 업데이트를 다시 적용
    const Y = await import('yjs');
    const before = fragText(b.doc);
    const upd = Y.encodeStateAsUpdate(a.doc);
    Y.applyUpdate(b.doc, upd);
    Y.applyUpdate(b.doc, upd);
    expect(fragText(b.doc)).toBe(before);
    expect((before.match(/놓친1/g) ?? []).length).toBe(1);
    a.destroy();
    b.destroy();
  });

  test('COL-01 RT 이벤트 연결: 끊긴 동안 놓친 이벤트를 커서로 이어 받고 중복이 없다', async () => {
    const rt1 = await openRt(choi);
    const ready = rt1.frames.find((f) => f.t === 'ready').seq as number;
    rt1.close();
    const made: string[] = [];
    for (let i = 0; i < 3; i++)
      made.push((await createPage(park, { teamspaceId: ts.id }, `놓친 이벤트 ${i} ${uniq()}`)).id);
    const rt2 = await openRt(choi, ready);
    await until(() => made.every((id) => JSON.stringify(rt2.events).includes(id)), 5_000, 'replay');
    const seqs = rt2.events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    expect(seqs.every((x) => x > ready)).toBe(true);
    rt2.close();
  });
});
