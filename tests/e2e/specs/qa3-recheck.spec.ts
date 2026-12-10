import {
  BASE_URL,
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { body, saveStatus, stored, textOf } from '../support/editor';
import { expect, psql, redisCli, test } from '../support/fixtures';
import { mailsTo } from '../support/mail';
import { openDoc, sleep, typeInto, until, type DocClient } from '../support/realtime';
import { appendBlocks, replaceBlocks, ulid, type Block } from '../support/ydoc';
import * as Y from 'yjs';

// QA 3차 — 2차에서 부분·미확인으로 남은 줄 다시 보기
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 임준호
let a: Session; // 한유나
let b: Session; // 권나리
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('lim.junho');
  a = await loginApi('han.yuna');
  b = await loginApi('kwon.nari');
  ts = await createTeamspace(owner, {
    name: `QA3 재확인 ${uniq()}`,
    visibility: 'closed',
    memberRole: 'edit',
  });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: ['han.yuna', 'kwon.nari'].map((h) => ({ subjectType: 'user', subjectId: uid(h) })),
  });
});
test.afterAll(async () => {
  for (const s of [owner, a, b]) await s?.dispose();
});
const paras = (n: number, p = '문단'): Block[] =>
  Array.from({ length: n }, (_, i) => ({ type: 'paragraph', parts: [`${p} ${i}`] }));
async function writeDoc(s: Session, pageId: string, blocks: Block[], replace = false) {
  const d = await openDoc(s, pageId);
  (replace ? replaceBlocks : appendBlocks)(d.doc, blocks);
  const lastStr =
    [...blocks]
      .reverse()
      .map((x) => ((x as any).parts ?? []).filter((q: any) => typeof q === 'string').join(''))
      .find(Boolean) ?? '';
  await until(
    async () => textOf(await stored(s, pageId)).includes(lastStr.slice(0, 30)),
    10_000,
    'doc saved',
  );
  return d;
}

test.describe('COL-02 · COL-04 · COL-06 · COL-07', () => {
  test('COL-02 상단 아바타 최대 5명 + "+N", 아바타를 누르면 그 사람 커서로 스크롤', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `프레즌스 ${uniq()}`);
    await writeDoc(owner, p.id, paras(80));
    const others = ['admin', 'han.yuna', 'kwon.nari', 'oh.sungmin', 'park.minsu', 'seo.jihoo'];
    for (const h of others)
      await owner.call('POST', `/pages/${p.id}/grants`, {
        subjectType: 'user',
        subjectId: uid(h),
        role: 'edit',
      });
    const sessions: Session[] = [];
    const docs: DocClient[] = [];
    try {
      for (const h of others) {
        const s = await loginApi(h);
        sessions.push(s);
        const d = await openDoc(s, p.id);
        d.provider.awareness!.setLocalStateField('user', {
          id: s.user.id,
          name: s.user.name,
          color: 'var(--collab-1)',
        });
        docs.push(d);
      }
      await loginUi(page, 'lim.junho', `p/${p.id}`);
      const grp = page.getByRole('group', { name: /^지금 보는 사람:/ });
      await expect(grp).toHaveAttribute('aria-label', /외 5명/);
      await expect(grp.getByRole('button', { name: /커서로 이동/ })).toHaveCount(5);
      await expect(grp).toContainText('+1');
      // 커서 위치로: 한유나 클라이언트의 커서를 마지막 문단에 둔다(y-prosemirror 상대 위치)
      const ha = docs[1]!;
      const frag = ha.doc.getXmlFragment('default');
      const last = frag.get(frag.length - 1) as Y.XmlElement;
      const txt = last.get(0) as Y.XmlText;
      const rel = Y.createRelativePositionFromTypeIndex(txt, 1);
      ha.provider.awareness!.setLocalStateField('cursor', {
        anchor: Y.relativePositionToJSON(rel),
        head: Y.relativePositionToJSON(rel),
      });
      const caret = page.locator(
        `.collaboration-carets__caret[data-user-id="${sessions[1]!.user.id}"]`,
      );
      await expect(caret).toBeAttached();
      expect(await caret.evaluate((e) => e.getBoundingClientRect().top > innerHeight)).toBe(true);
      await grp.getByRole('button', { name: '한유나님 커서로 이동' }).click();
      await expect
        .poll(() =>
          caret.evaluate((e) => {
            const r = e.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight;
          }),
        )
        .toBe(true);
    } finally {
      docs.forEach((d) => d.destroy());
      for (const s of sessions) await s.dispose();
    }
  });

  test('COL-04 원격 변경으로 되돌릴 대상이 사라진 단계는 건너뛴다(Ctrl+Z 한 번에 그 앞 단계가 되돌려짐)', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `되돌리기 ${uniq()}`);
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
    await body(page).click();
    await page.keyboard.type('첫째문단');
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('첫째문단'),
      8_000,
      's1',
    );
    await page.keyboard.press('Enter');
    // 편집기 undo 묶음 경계(captureTimeout)를 넘기려고 저장 확인을 기다린다
    await expect(saveStatus(page).getByText('저장됨')).toBeVisible();
    await page.keyboard.type('둘째문단');
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('둘째문단'),
      8_000,
      's2',
    );
    // 다른 사람이 둘째 문단을 지운다
    const d = await openDoc(a, p.id);
    const frag = d.doc.getXmlFragment('default');
    let idx = -1;
    frag
      .toArray()
      .forEach((n, i) => (n as Y.XmlElement).toString().includes('둘째문단') && (idx = i));
    expect(idx).toBeGreaterThanOrEqual(0);
    d.doc.transact(() => frag.delete(idx, 1));
    await expect(body(page)).not.toContainText('둘째문단');
    await page.keyboard.press('Control+z');
    await expect(body(page)).not.toContainText('첫째문단', { timeout: 3_000 });
    d.destroy();
  });

  test('COL-06 삭제 기록은 정리(GC): 큰 글을 쓰고 지우기를 반복해도 저장 상태가 커지지 않고, 버전 스냅샷은 그대로 복원된다', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `GC ${uniq()}`);
    const d = await writeDoc(owner, p.id, [{ type: 'paragraph', parts: ['기준 문단'] }]);
    // 버전 하나 만들기(10분 유휴 대신 시각 조작: 편집 기록 last를 11분 전으로)
    const size = () =>
      Number(psql(`SELECT octet_length(ydoc_state) FROM page_documents WHERE page_id='${p.id}'`));
    await sleep(2_500);
    const s0 = size();
    const big = '가'.repeat(50_000);
    for (let i = 0; i < 10; i++) {
      typeInto(d.doc, big, 0);
      await sleep(300);
      const t = (d.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
      t.delete(t.length - big.length, big.length);
      await sleep(300);
    }
    await until(
      async () => !JSON.stringify(await stored(owner, p.id)).includes('가가가'),
      8_000,
      'deleted',
    );
    await sleep(2_500);
    const s1 = size();
    test.info().annotations.push({
      type: 'metric',
      description: `상태 크기 ${s0}B → 10×50,000자 쓰고 지운 뒤 ${s1}B`,
    });
    console.log(`[COL-06] 상태 ${s0}B → ${s1}B`);
    expect(s1).toBeLessThan(s0 + 50_000);
    // 버전 스냅샷은 GC와 무관: 큰 글이 있을 때 스냅샷 → 지우고 GC → 그 버전 복원하면 글이 돌아온다
    test.setTimeout(200_000);
    typeInto(d.doc, '스냅샷보존' + '나'.repeat(20_000), 0);
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('스냅샷보존'),
      8_000,
      'big2',
    );
    redisCli(
      'HSET',
      `collab:edit:${p.id}`,
      'last',
      String(Date.now() - 11 * 60_000),
      'first',
      String(Date.now() - 11 * 60_000),
    );
    let vid = '';
    await until(
      async () => {
        const items = ((await owner.call('GET', `/pages/${p.id}/versions`)).body.items ??
          []) as any[];
        vid = items[0]?.id ?? '';
        return !!vid;
      },
      130_000,
      'snapshot',
    );
    const t = (d.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    t.delete(0, t.length);
    await until(
      async () => !JSON.stringify(await stored(owner, p.id)).includes('스냅샷보존'),
      8_000,
      'deleted2',
    );
    d.destroy();
    await sleep(2_500);
    console.log(`[COL-06] 지운 뒤 상태 ${size()}B`);
    expect((await owner.call('POST', `/versions/${vid}/restore`, {})).status).toBeLessThan(300);
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('스냅샷보존'),
      10_000,
      'restored',
    );
  });

  test('COL-07 열어 둔 페이지가 휴지통으로 가면 화면이 바뀌고(5초 안), 잠기면 읽기 전용으로 바뀐다', async ({
    page,
    browser,
  }) => {
    const p1 = await createPage(owner, { teamspaceId: ts.id }, `휴지통감 ${uniq()}`);
    await writeDoc(owner, p1.id, [{ type: 'paragraph', parts: ['휴지통으로 갈 본문'] }]);
    const p2 = await createPage(owner, { teamspaceId: ts.id }, `잠길 ${uniq()}`);
    await writeDoc(owner, p2.id, [{ type: 'paragraph', parts: ['잠길 본문'] }]);
    await loginUi(page, 'han.yuna', `p/${p1.id}`);
    await expect(body(page)).toContainText('휴지통으로 갈 본문');
    await expect(body(page)).toHaveAttribute('contenteditable', 'true');
    const ctx2 = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    const p2page = await ctx2.newPage();
    try {
      await loginUi(p2page, 'han.yuna', `p/${p2.id}`);
      await expect(body(p2page)).toHaveAttribute('contenteditable', 'true');
      const t0 = Date.now();
      expect((await owner.call('DELETE', `/pages/${p1.id}`)).status).toBe(200);
      expect((await owner.call('PATCH', `/pages/${p2.id}`, { locked: true })).status).toBe(200);
      await expect(page.getByText('휴지통으로 갈 본문')).toHaveCount(0, { timeout: 5_000 });
      await expect(
        page
          .getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' })
          .or(page.getByText(/휴지통에 있는 페이지/)),
      ).toBeVisible({ timeout: 5_000 });
      const dtTrash = Date.now() - t0;
      await expect(body(p2page)).toHaveAttribute('contenteditable', 'false', { timeout: 5_000 });
      await expect(p2page.getByText(/님이 .+에 잠금|잠김/).first()).toBeVisible();
      console.log(`[COL-07] 휴지통 반영 ${dtTrash}ms, 잠금 반영 ${Date.now() - t0}ms`);
      expect(Date.now() - t0).toBeLessThan(5_000);
    } finally {
      await ctx2.close();
    }
  });
});

test.describe('NOTI-03 · PERM-04 · PERM-05', () => {
  test('NOTI-03 허용 사내 도메인 밖 주소(@gmail.test)로는 메일을 보내지 않는다(같은 묶음의 사내 주소는 보냄)', async () => {
    test.setTimeout(240_000);
    const ws = psql(`SELECT workspace_id FROM workspace_members LIMIT 1`);
    const outEmail = `qa3.outsider.${uniq()}@gmail.test`;
    const outId = psql(
      `INSERT INTO users (id, email, password_hash, name, preferences) SELECT gen_random_uuid(), '${outEmail}', password_hash, '외부메일 사용자', '{}' FROM users WHERE email='${email('admin')}' RETURNING id`,
    ).split('\n')[0]!;
    psql(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('${ws}', '${outId}', 'member')`,
    );
    await owner.call('POST', `/teamspaces/${ts.id}/members`, {
      members: [{ subjectType: 'user', subjectId: outId }],
    });
    const since = new Date(Date.now() - 1000);
    psql(
      `UPDATE email_digests SET sent_at = now() - interval '31 minutes' WHERE user_id IN ('${outId}','${uid('han.yuna')}')`,
    );
    const p = await createPage(owner, { teamspaceId: ts.id }, `도메인 밖 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    appendBlocks(d.doc, [
      {
        type: 'paragraph',
        parts: [
          '메일 확인 ',
          { mention: { kind: 'user', id: outId } },
          ' 그리고 ',
          { mention: { kind: 'user', id: uid('han.yuna') } },
        ],
      },
    ]);
    await until(
      () =>
        Number(
          psql(`SELECT count(*) FROM notifications WHERE page_id='${p.id}' AND type='mention'`),
        ) === 2,
      15_000,
      'mentions',
    );
    d.destroy();
    psql(
      `UPDATE notifications SET updated_at = now() - interval '11 minutes', created_at = now() - interval '11 minutes' WHERE page_id='${p.id}' AND read_at IS NULL`,
    );
    await until(
      async () => (await mailsTo(email('han.yuna'), since)).length > 0,
      150_000,
      'inside mail',
    );
    await until(
      () =>
        psql(
          `SELECT count(*) FROM notifications WHERE page_id='${p.id}' AND user_id='${outId}' AND emailed_at IS NOT NULL`,
        ) !== '0',
      60_000,
      'outsider processed',
    ).catch(() => null);
    const r = await fetch(
      `${process.env.LIBRO_E2E_MAILPIT_API ?? 'http://localhost:8026/api/v1'}/search?query=${encodeURIComponent(`to:"${outEmail}"`)}`,
    );
    const j = (await r.json()) as { messages: unknown[] };
    expect(j.messages).toHaveLength(0);
  });

  test('PERM-04 상속된 부여는 바꾸지 못하고 출처 페이지 링크 · 링크 복사(권한 있는 사람만 열림)', async ({
    page,
    browser,
  }) => {
    const parent = await createPage(owner, { teamspaceId: ts.id }, `출처 상위 ${uniq()}`);
    const child = await createPage(owner, { parentId: parent.id }, `상속 하위 ${uniq()}`);
    await owner.call('POST', `/pages/${parent.id}/grants`, {
      subjectType: 'user',
      subjectId: uid('park.minsu'),
      role: 'comment',
    });
    await loginUi(page, 'lim.junho', `p/${child.id}`);
    await page.getByRole('button', { name: '공유', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: /공유$/ });
    const row = dlg.locator('[data-share-row]').filter({ hasText: '박민수' });
    await expect(row).toBeVisible();
    await expect(row.getByRole('combobox')).toHaveCount(0);
    await expect(row.getByRole('button', { name: /권한 삭제/ })).toHaveCount(0);
    const src = row.getByRole('link', { name: `‘${parent.title}’에서 상속` });
    await expect(src).toBeVisible();
    await dlg.getByRole('button', { name: '링크 복사' }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(`${BASE_URL}p/${child.id}`);
    await src.click();
    await expect(page).toHaveURL(new RegExp(`p/${parent.id}`));
    // 복사한 링크: 권한 있는 사람은 열리고, 없는 사람은 404 화면
    for (const [h, ok] of [
      ['park.minsu', true],
      ['choi.jiwon', false],
    ] as const) {
      const c = await browser.newContext({ timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
      const pg = await c.newPage();
      await loginUi(pg, h);
      await pg.goto(copied);
      if (ok) await expect(body(pg)).toBeVisible();
      else
        await expect(
          pg.getByRole('heading', { name: '페이지가 없거나 접근 권한이 없습니다' }),
        ).toBeVisible();
      await c.close();
    }
  });

  test('PERM-05 받은 사람은 알림에서 바로 역할을 골라 승인하거나 거절한다', async ({ page }) => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `요청대상 ${uniq()}`);
    const target2 = await createPage(owner, { teamspaceId: ts.id }, `거절대상 ${uniq()}`);
    const req = await loginApi('yoon.seoyeon');
    try {
      for (const t of [target, target2])
        expect(
          (await req.call('POST', '/access-requests', { pageId: t.id, reason: 'QA3 요청' })).status,
        ).toBeLessThan(300);
      await loginUi(page, 'lim.junho', 'inbox');
      const approve = page.getByRole('button', {
        name: `윤서연님의 ‘${target.title}’ 접근 요청 승인 (보기)`,
      });
      await expect(approve).toBeVisible();
      const item = page
        .locator('li')
        .filter({ hasText: target.title })
        .filter({ has: page.getByRole('combobox') })
        .last();
      await item
        .getByRole('combobox', { name: '윤서연님에게 줄 권한' })
        .selectOption({ label: '편집' });
      await page
        .getByRole('button', { name: `윤서연님의 ‘${target.title}’ 접근 요청 승인 (편집)` })
        .click();
      await expect(page.getByText('편집 권한을 줬습니다')).toBeVisible();
      expect((await req.call('GET', `/pages/${target.id}`)).body.myRole).toBe('edit');
      await page
        .getByRole('button', { name: `윤서연님의 ‘${target2.title}’ 접근 요청 거절` })
        .click();
      await expect(page.getByText('요청을 거절했습니다')).toBeVisible();
      expect((await req.call('GET', `/pages/${target2.id}`)).status).toBe(404);
    } finally {
      await req.dispose();
    }
  });
});

test.describe('SRCH-01 · SRCH-02', () => {
  test('SRCH-01 빠른 검색 결과에서 Ctrl+Enter는 새 탭으로 연다(지금 탭은 그대로)', async ({
    page,
    context,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `새탭검색 ${uniq()}`);
    await loginUi(page, 'lim.junho');
    const before = page.url();
    await page.keyboard.press('Control+k');
    await page.keyboard.type(p.title);
    const dlg = page.getByRole('dialog', { name: /검색/ });
    await expect(dlg.getByRole('option', { selected: true })).toHaveAccessibleName(
      new RegExp(p.title),
    );
    const popup = context.waitForEvent('page');
    await page.keyboard.press('Control+Enter');
    const np = await popup;
    await np.waitForURL(new RegExp(`p/${p.id}`));
    expect(page.url()).toBe(before);
  });

  test('SRCH-02 전체 검색 결과(일치 구절)를 누르면 그 블록으로 스크롤하고 강조', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `블록이동 ${uniq()}`);
    const word = `깊은곳단어${uniq()}`;
    await writeDoc(owner, p.id, [
      ...paras(60),
      { type: 'paragraph', parts: [`여기 ${word} 있음`] },
    ]);
    await until(
      async () => (await owner.call('POST', '/search', { q: word })).body.items?.length > 0,
      15_000,
      'indexed',
    );
    await loginUi(page, 'lim.junho', `search?q=${encodeURIComponent(word)}`);
    const res = page
      .getByRole('list', { name: '검색 결과' })
      .or(page.getByRole('region', { name: '검색 결과' }))
      .first();
    const snip = page.locator(`a[href*="#b-"]`).filter({ hasText: word }).first();
    await expect(snip).toBeVisible();
    void res;
    await page.evaluate(() => {
      (window as any).__hl = [];
      new MutationObserver((ms) =>
        ms.forEach((m) => {
          const el = m.target as HTMLElement;
          if (m.attributeName === 'class' && el.classList?.contains('libro-block-highlight'))
            (window as any).__hl.push(el.textContent?.slice(0, 40));
        }),
      ).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });
    await snip.click();
    await expect(page).toHaveURL(/#b-/);
    const blk = body(page).locator('p, h1, h2, h3, li').filter({ hasText: word }).first();
    await expect
      .poll(() =>
        blk.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight;
        }),
      )
      .toBe(true);
    // SPA 이동이면 관찰자가 남아 있다. 강조 클래스가 그 블록에 붙었는지
    await expect
      .poll(() => page.evaluate(() => (window as any).__hl ?? null), { timeout: 5_000 })
      .toEqual(expect.arrayContaining([expect.stringContaining(word)]));
  });
});

test.describe('VER-01 · VER-03', () => {
  test('VER-01 연속 편집 30분마다 스냅샷(interval), 복원·가져오기 직전 스냅샷(before_restore·before_import)', async () => {
    test.setTimeout(240_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `버전 ${uniq()}`);
    const d = await writeDoc(owner, p.id, [{ type: 'paragraph', parts: ['처음'] }]);
    // 연속 편집: 처음 편집 시각을 31분 전으로(마지막 편집은 지금) → 다음 tick(60초)에 interval
    await until(
      () => redisCli('HGET', `collab:edit:${p.id}`, 'last') !== '',
      10_000,
      'edit tracked',
    );
    redisCli('HSET', `collab:edit:${p.id}`, 'first', String(Date.now() - 31 * 60_000));
    typeInto(d.doc, ' 계속 편집', 0);
    const reasons = async () =>
      ((await owner.call('GET', `/pages/${p.id}/versions`)).body.items as any[]).map(
        (v) => v.reason,
      );
    await until(async () => (await reasons()).includes('interval'), 130_000, 'interval snapshot');
    d.destroy();
    // 복원 직전
    const vs = (await owner.call('GET', `/pages/${p.id}/versions`)).body.items as any[];
    const d2 = await openDoc(owner, p.id);
    typeInto(d2.doc, ' 복원 전 변경', 0);
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('복원 전 변경'),
      8_000,
      'changed',
    );
    d2.destroy();
    expect((await owner.call('POST', `/versions/${vs[0].id}/restore`, {})).status).toBeLessThan(
      300,
    );
    await until(async () => (await reasons()).includes('before_restore'), 10_000, 'before_restore');
    const br = ((await owner.call('GET', `/pages/${p.id}/versions`)).body.items as any[]).find(
      (v) => v.reason === 'before_restore',
    );
    expect(JSON.stringify((await owner.call('GET', `/versions/${br.id}`)).body)).toContain(
      '복원 전 변경',
    );
    // 가져오기 직전: 기존 페이지에 Markdown 덧붙이기
    const md = Buffer.from('# 가져온 제목\n\n가져온 본문\n');
    const u = await owner.call('POST', '/imports/uploads', {
      kind: 'markdown',
      name: 'a.md',
      size: md.length,
    });
    await fetch(new URL(u.body.upload.url, BASE_URL), {
      method: 'PUT',
      headers: u.body.upload.headers,
      body: new Uint8Array(md),
    });
    const j = await owner.call('POST', '/imports', {
      kind: 'markdown',
      uploadId: u.body.uploadId,
      target: { pageId: p.id, mode: 'append' },
    });
    expect(j.status, JSON.stringify(j.body)).toBeLessThan(300);
    await until(async () => (await reasons()).includes('before_import'), 60_000, 'before_import');
  });

  test('VER-03 버전 비교: 추가는 초록 밑줄, 삭제는 빨간 취소선(블록·글자 단위)', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `비교 ${uniq()}`);
    const d = await writeDoc(owner, p.id, [
      { type: 'paragraph', parts: ['남는 글자 지울말 끝'] },
      { type: 'paragraph', parts: ['통째로 지울 블록'] },
    ]);
    d.destroy();
    test.setTimeout(150_000);
    // 버전 하나: 마지막 편집을 11분 전으로(유휴 10분) → 다음 tick(60초)에 idle 스냅샷
    await until(
      () => redisCli('HGET', `collab:edit:${p.id}`, 'last') !== '',
      10_000,
      'edit tracked',
    );
    redisCli(
      'HSET',
      `collab:edit:${p.id}`,
      'last',
      String(Date.now() - 11 * 60_000),
      'first',
      String(Date.now() - 11 * 60_000),
    );
    await until(
      async () =>
        ((await owner.call('GET', `/pages/${p.id}/versions`)).body.items ?? []).length > 0,
      130_000,
      'idle snapshot',
    );
    const d2 = await openDoc(owner, p.id);
    replaceBlocks(d2.doc, [
      { type: 'paragraph', parts: ['남는 글자 새말 끝'] },
      { type: 'paragraph', parts: ['새로 생긴 블록'] },
    ]);
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('새로 생긴 블록'),
      8_000,
      'v2',
    );
    d2.destroy();
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await page.getByRole('button', { name: '버전 기록' }).click();
    await page
      .getByRole('button', { name: /자동 저장/ })
      .first()
      .click();
    await page
      .getByRole('tab', { name: '지금과 비교' })
      .or(page.getByRole('button', { name: '지금과 비교' }))
      .first()
      .click();
    const ins = page.locator('ins').filter({ hasText: '새말' }).first();
    const del = page.locator('del').filter({ hasText: '지울말' }).first();
    await expect(ins).toBeVisible();
    await expect(del).toBeVisible();
    const st = async (l: typeof ins) =>
      l.evaluate((e) => {
        const s = getComputedStyle(e);
        return {
          deco: s.textDecorationLine,
          color: s.color,
          dcolor: s.textDecorationColor,
          bg: s.backgroundColor,
        };
      });
    const si = await st(ins);
    const sd = await st(del);
    console.log('[VER-03] ins', JSON.stringify(si), 'del', JSON.stringify(sd));
    const rgb = (c: string) => (c.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    const greenish = (c: string) => {
      const [r, g, b] = rgb(c);
      return g! > r! && g! > b!;
    };
    const reddish = (c: string) => {
      const [r, g, b] = rgb(c);
      return r! > g! && r! > b!;
    };
    expect(si.deco).toContain('underline');
    expect(greenish(si.dcolor) || greenish(si.color) || greenish(si.bg)).toBe(true);
    expect(sd.deco).toContain('line-through');
    expect(reddish(sd.dcolor) || reddish(sd.color) || reddish(sd.bg)).toBe(true);
    await expect(page.getByText('통째로 지울 블록')).toBeVisible();
  });
});

test.describe('VRF-01 · VRF-02 · TPL-02', () => {
  test('VRF-01 검증 후 블록 30% 이상 바뀌면 "검증 후 수정됨" · 검증·해제는 기록(감사 로그·페이지 활동)에 남는다', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `검증수정 ${uniq()}`);
    const d = await writeDoc(owner, p.id, paras(10, '원래'));
    expect(
      (await owner.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 3 })).status,
    ).toBe(200);
    // 2개(20%) 바꾸면 아직 아님
    const frag = d.doc.getXmlFragment('default');
    const textEls = () =>
      frag.toArray().filter((n) => (n as Y.XmlElement).toString().includes('원래'));
    const all = textEls();
    expect(all).toHaveLength(10);
    const setText = (i: number, s: string) => {
      const el = all[i] as Y.XmlElement;
      const t = el.get(0) as Y.XmlText;
      t.delete(0, t.length);
      t.insert(0, s);
    };
    d.doc.transact(() => [0, 1].forEach((i) => setText(i, `바뀜 ${i}`)));
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('바뀜 1'),
      8_000,
      '20%',
    );
    await sleep(1500);
    expect(
      (await owner.call('GET', `/pages/${p.id}`)).body.verification?.modifiedAfter ?? false,
    ).toBe(false);
    d.doc.transact(() => [2, 3].forEach((i) => setText(i, `바뀜 ${i}`)));
    await until(
      async () =>
        (await owner.call('GET', `/pages/${p.id}`)).body.verification?.modifiedAfter === true,
      15_000,
      'modifiedAfter',
    );
    d.destroy();
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    await expect(page.getByText('검증 후 수정됨')).toBeVisible();
    expect((await owner.call('DELETE', `/pages/${p.id}/verification`)).status).toBe(200);
    const admin = await loginApi('admin');
    const logs = JSON.stringify((await admin.call('GET', `/admin/audit-logs?limit=200`)).body);
    await admin.dispose();
    expect(logs).toContain('page.verified');
    expect(logs).toContain('page.unverified');
    expect(logs).toContain(p.id);
  });

  test('VRF-02 검증자가 비활성이면 검토 기한 알림은 페이지 전체 권한자·팀스페이스 소유자에게', async () => {
    test.setTimeout(14 * 60_000);
    const vp = await createPage(owner, { teamspaceId: ts.id }, `비활성검증자 ${uniq()}`);
    expect(
      (
        await owner.call('POST', `/pages/${vp.id}/grants`, {
          subjectType: 'user',
          subjectId: uid('han.yuna'),
          role: 'full',
        })
      ).status,
    ).toBe(200);
    const r = await a.call('PUT', `/pages/${vp.id}/verification`, { expiresInMonths: 1 });
    expect(r.status).toBe(200);
    const admin = await loginApi('admin');
    try {
      expect(
        (await admin.call('PATCH', `/admin/members/${uid('han.yuna')}`, { active: false })).status,
      ).toBe(200);
      psql(
        `UPDATE page_verifications SET expires_at = now() - interval '1 hour', notified_14d_at = NULL, notified_due_at = NULL WHERE page_id='${vp.id}'`,
      );
      await until(
        () =>
          Number(
            psql(
              `SELECT count(*) FROM notifications WHERE page_id='${vp.id}' AND type IN ('review_expired','review_due')`,
            ),
          ) > 0,
        12 * 60_000,
        'review cron',
      );
      const to = psql(
        `SELECT string_agg(u.email, ',') FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.page_id='${vp.id}' AND n.type IN ('review_expired','review_due')`,
      );
      console.log('[VRF-02] 받은 사람', to);
      expect(to).toContain(email('lim.junho'));
      expect(to).not.toContain(email('han.yuna'));
    } finally {
      await admin.call('PATCH', `/admin/members/${uid('han.yuna')}`, { active: true });
      await admin.dispose();
      a = await loginApi('han.yuna');
    }
  });

  test('TPL-02 템플릿 안 링크·멘션: 사용하는 사람이 볼 수 없는 대상은 LINK-02 규칙대로 숨겨진다', async ({
    page,
  }) => {
    const secretTs = await createTeamspace(owner, { name: `비밀 ${uniq()}`, visibility: 'closed' });
    const secret = await createPage(owner, { teamspaceId: secretTs.id }, `비밀문서 ${uniq()}`);
    const src = await createPage(owner, { teamspaceId: ts.id }, `링크 템플릿 원본 ${uniq()}`);
    const d = await openDoc(owner, src.id);
    appendBlocks(d.doc, [
      { type: 'paragraph', parts: ['참고 ', { mention: { kind: 'page', id: secret.id } }] },
      { type: 'pageRef', pageId: secret.id },
    ]);
    await until(
      async () => JSON.stringify(await stored(owner, src.id)).includes(secret.id),
      8_000,
      'refs',
    );
    d.destroy();
    const tp = await owner.call('POST', '/templates', {
      fromPageId: src.id,
      name: `링크템플릿 ${uniq()}`,
      scope: 'teamspace',
      teamspaceId: ts.id,
    });
    expect(tp.status, JSON.stringify(tp.body)).toBeLessThan(300);
    const tid = tp.body.id ?? tp.body.template?.id;
    const target = await createPage(a, { teamspaceId: ts.id }, '');
    const use = await a.call('POST', `/templates/${tid}/apply`, { pageId: target.id });
    expect(use.status, JSON.stringify(use.body)).toBeLessThan(300);
    const usedId = use.body.pageId ?? use.body.page?.id ?? target.id;
    await loginUi(page, 'han.yuna', `p/${usedId}`);
    await expect(body(page)).toContainText('참고');
    await expect(body(page)).not.toContainText(secret.title);
    await expect(
      body(page)
        .getByText(/접근 권한 없는 페이지|접근할 수 없는 페이지|볼 수 없는 페이지/)
        .first(),
    ).toBeVisible();
    expect(JSON.stringify((await a.call('GET', `/pages/${usedId}`)).body)).not.toContain(
      secret.title,
    );
  });
});

test.describe('ADM-03 · ADM-05', () => {
  test('ADM-03 워크스페이스 이름·로고가 화면에 반영, 기본 검토 주기가 검증 기본 기간, 이메일 알림 기본값이 설정 안 한 사람에게 적용', async ({
    page,
  }) => {
    const admin = await loginApi('admin');
    const cur = (await admin.call('GET', '/admin/workspace')).body;
    try {
      const name = `세아 QA3 ${uniq()}`.slice(0, 30);
      expect(
        (
          await admin.call('PATCH', '/admin/workspace', {
            name,
            settings: { reviewMonths: 3, emailDefault: false },
          })
        ).status,
      ).toBe(200);
      await page.setContent('<div style="width:64px;height:64px;background:#0077c8"></div>');
      const png = await page.screenshot({ clip: { x: 0, y: 0, width: 64, height: 64 } });
      const lr = await admin.ctx.fetch(`${BASE_URL}api/v1/admin/workspace/logo`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'image/png' },
        data: png,
      });
      expect(lr.status(), await lr.text()).toBe(200);
      await loginUi(page, 'kwon.nari');
      await page
        .getByRole('navigation', { name: '사이드바' })
        .getByRole('button', { name: /워크스페이스|세아리브로/ })
        .first()
        .click();
      await expect(page.getByRole('menu').getByText(name)).toBeVisible();
      await page.keyboard.press('Escape');
      const logo = page.getByRole('navigation', { name: '사이드바' }).locator('img').first();
      await expect(logo).toBeVisible();
      expect(await logo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(
        true,
      );
      // 검증 기본 기간 = 3개월
      const vp = await createPage(owner, { teamspaceId: ts.id }, `기본기간 ${uniq()}`);
      const v = (await owner.call('PUT', `/pages/${vp.id}/verification`, {})).body.verification;
      const months = (new Date(v.expiresAt).getTime() - Date.now()) / (30.4 * 86400_000);
      expect(Math.round(months)).toBe(3);
      // 이메일 기본값: 직접 바꾼 적 없는 사람
      const fresh = psql(
        `SELECT u.email FROM users u WHERE NOT (u.preferences ? 'notifications') AND u.email LIKE '%@sae-a.test' AND u.deactivated_at IS NULL AND u.email NOT IN ('${email('kang.dongwook')}','${email('yoon.seoyeon')}') LIMIT 1`,
      );
      const fs = await loginApi(fresh.split('@')[0]!);
      const ns = (await fs.call('GET', '/me/notification-settings')).body;
      console.log('[ADM-03] 기본값 false 일 때', fresh, JSON.stringify(ns));
      await fs.dispose();
      expect(ns.email).toBe('off');
    } finally {
      await admin.call('PATCH', '/admin/workspace', {
        name: cur.name,
        settings: {
          reviewMonths: cur.settings.reviewMonths,
          emailDefault: cur.settings.emailDefault,
        },
      });
      await admin.call('DELETE', '/admin/workspace/logo');
      await admin.dispose();
    }
  });

  test('ADM-05 Rate limit: 업로드(분당 60)·가져오기·내보내기(시간당 60)를 넘으면 429 + Retry-After', async () => {
    test.setTimeout(180_000);
    const s = await loginApi('choi.jiwon');
    try {
      const p = await createPage(s, { private: true }, `한도 ${uniq()}`);
      for (const k of ['file-upload', 'io']) {
        const keys = redisCli('--scan', '--pattern', `rl:${k}:*`).split('\n').filter(Boolean);
        if (keys.length) redisCli('DEL', ...keys);
      }
      const up: number[] = [];
      for (let i = 0; i < 62; i++)
        up.push(
          (
            await s.call('POST', '/files/uploads', {
              pageId: p.id,
              name: `a${i}.png`,
              size: 100,
              mime: 'image/png',
            })
          ).status,
        );
      const firstUp429 = up.indexOf(429);
      console.log('[ADM-05] 업로드 상태', up.slice(0, 3), '첫 429', firstUp429);
      expect(firstUp429).toBe(60);
      const last = await s.call('POST', '/files/uploads', {
        pageId: p.id,
        name: 'z.png',
        size: 100,
        mime: 'image/png',
      });
      expect(last.status).toBe(429);
      expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
      const io: number[] = [];
      for (let i = 0; i < 62; i++)
        io.push(
          (
            await s.call('POST', '/imports/uploads', {
              kind: 'markdown',
              name: `x${i}.md`,
              size: 10,
            })
          ).status,
        );
      const firstIo429 = io.indexOf(429);
      console.log('[ADM-05] IO 상태 첫 429', firstIo429, io.slice(0, 3));
      expect(firstIo429).toBe(60);
    } finally {
      for (const k of ['file-upload', 'io']) {
        const keys = redisCli('--scan', '--pattern', `rl:${k}:*`).split('\n').filter(Boolean);
        if (keys.length) redisCli('DEL', ...keys);
      }
      await s.dispose();
    }
  });
});

test.describe('IO-05 · IO-06 · B10', () => {
  test('IO-06 가져오기 진행률 UI: 업로드 진행률 → 변환 진행률 → 완료(작업 목록에도 상태)', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const root = await createPage(owner, { teamspaceId: ts.id }, `가져오기UI ${uniq()}`);
    await loginUi(page, 'lim.junho', `p/${root.id}`);
    await page.getByRole('button', { name: '페이지 메뉴' }).click();
    await page
      .getByRole('menuitem', { name: /가져오기/ })
      .first()
      .click();
    const dlg = page.getByRole('dialog', { name: /가져오기/ });
    await expect(dlg).toBeVisible();
    await dlg
      .getByRole('radio', { name: /Markdown/ })
      .check()
      .catch(() =>
        dlg
          .getByText(/Markdown/)
          .first()
          .click(),
      );
    const md = `# 큰 문서\n\n${Array.from({ length: 3000 }, (_, i) => `- 항목 ${i}`).join('\n')}\n`;
    await dlg
      .locator('input[type=file]')
      .setInputFiles({ name: 'big.md', mimeType: 'text/markdown', buffer: Buffer.from(md) });
    const seen = new Set<string>();
    await dlg
      .getByRole('button', { name: /가져오기 시작|가져오기$/ })
      .last()
      .click();
    await until(
      async () => {
        const got = await page.evaluate(() =>
          [...document.querySelectorAll('[role=dialog] [role=progressbar]')].map(
            (b) => `bar:${b.getAttribute('aria-label')}:${b.getAttribute('aria-valuenow')}`,
          ),
        );
        got.forEach((g) => seen.add(g));
        return await page
          .getByText(/가져왔습니다|가져오기를 마쳤습니다|완료/)
          .first()
          .isVisible()
          .catch(() => false);
      },
      120_000,
      'import done',
    );
    console.log('[IO-06] 본 진행률', [...seen]);
    expect(seen.size).toBeGreaterThan(0);
    await page.goto(`${BASE_URL}jobs`);
    await expect(page.getByText(/완료/).first()).toBeVisible();
  });

  test('IO-05 PDF 머리글(로고·문서 제목)·바닥글(쪽 번호, 내보낸 사람·시각) — PDF 글자 추출', async () => {
    test.setTimeout(240_000);
    const p = await createPage(owner, { teamspaceId: ts.id }, `PDF머리글 ${uniq()}`);
    await writeDoc(owner, p.id, paras(120, '긴 PDF 본문 줄'));
    const r = await owner.call('POST', '/exports', {
      kind: 'pdf',
      pageId: p.id,
      options: { paper: 'A4', orientation: 'portrait' },
    });
    expect(r.status).toBeLessThan(300);
    const id = r.body.id ?? r.body.job?.id;
    let job: any;
    await until(
      async () =>
        ['done', 'failed'].includes(
          (job = (await owner.call('GET', `/exports/${id}`)).body).status,
        ),
      200_000,
      'pdf',
    );
    expect(job.status).toBe('done');
    const dl = (await owner.call('GET', `/exports/${id}/download`)).body;
    const buf = Buffer.from(await (await fetch(new URL(dl.url, BASE_URL))).arrayBuffer());
    const { pdfText } = await import('../support/pdftext');
    const pages = pdfText(buf);
    console.log(`[IO-05] ${pages.length}쪽, 1쪽 앞 200자: ${pages[0]?.slice(0, 200)}`);
    console.log(`[IO-05] 마지막 쪽 끝 200자: ${pages.at(-1)?.slice(-200)}`);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    for (const [i, t] of pages.entries()) {
      expect(t, `${i + 1}쪽 제목`).toContain(p.title);
      expect(t, `${i + 1}쪽 쪽 번호`).toMatch(new RegExp(`\\n${i + 1}\\n / \\n${pages.length}\\n`));
      expect(t, `${i + 1}쪽 로고`).toContain('SAE-A Libro');
      expect(t, `${i + 1}쪽 내보낸 사람`).toContain('임준호');
    }
    expect(pages[0]).toMatch(/20\d\d[.\-년 ]+\d{1,2}[.\-월 ]+\d{1,2}/);
  });

  test('B10 첫 블록이 목차인 페이지: 제목 목록이 보이고 누르면 그 제목으로 이동', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `첫블록목차 ${uniq()}`);
    const d = await openDoc(owner, p.id);
    const frag = d.doc.getXmlFragment('default');
    d.doc.transact(() => {
      frag.delete(0, frag.length);
      const toc = new Y.XmlElement('toc');
      toc.setAttribute('blockId', ulid());
      frag.insert(0, [toc]);
    });
    appendBlocks(d.doc, [
      ...paras(40, '앞'),
      { type: 'heading', level: 2, parts: ['목차대상제목'] },
      ...paras(40, '뒤'),
    ]);
    await until(
      async () => JSON.stringify(await stored(owner, p.id)).includes('목차대상제목'),
      8_000,
      'saved',
    );
    d.destroy();
    await loginUi(page, 'lim.junho', `p/${p.id}`);
    const tocNav = page.getByRole('navigation', { name: /목차/ }).first();
    await expect(tocNav).toBeVisible();
    const link = tocNav
      .getByRole('link', { name: '목차대상제목' })
      .or(tocNav.getByRole('button', { name: '목차대상제목' }))
      .first();
    await expect(link).toBeVisible();
    await link.click();
    const h = body(page).getByRole('heading', { name: '목차대상제목' });
    await expect
      .poll(() =>
        h.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight;
        }),
      )
      .toBe(true);
  });
});
