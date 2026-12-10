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
import { body, stored, textOf } from '../support/editor';
import { expect, psql, test } from '../support/fixtures';
import { mailBody, mailsTo } from '../support/mail';
import { openDoc, openRt, sleep, until } from '../support/realtime';
import { appendBlocks, cdoc, replaceBlocks } from '../support/ydoc';

// M2: LINK-01~04 · CMT-01~03 · NOTI-01~03
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
let owner: Session; // 정혜진(팀스페이스 소유자)
let member: Session; // 강동욱(멤버)
let member2: Session; // 윤서연(멤버)
let outsider: Session; // 박민수(비멤버, 비공개라 못 봄)
let ts: { id: string; name: string };
test.beforeAll(async () => {
  owner = await loginApi('jung.hyejin');
  member = await loginApi('kang.dongwook');
  member2 = await loginApi('yoon.seoyeon');
  outsider = await loginApi('park.minsu');
  ts = await createTeamspace(owner, { name: `QA M2 ${uniq()}`, visibility: 'closed' });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [
      { subjectType: 'user', subjectId: uid('kang.dongwook') },
      { subjectType: 'user', subjectId: uid('yoon.seoyeon') },
    ],
  });
});
test.afterAll(async () => {
  for (const s of [owner, member, member2, outsider]) await s?.dispose();
});

const notis = async (s: Session, pageId?: string) => {
  const r = await s.call('GET', '/notifications?limit=100');
  return (r.body.items as any[]).filter((n) => !pageId || n.pageId === pageId);
};
async function writeDoc(
  s: Session,
  pageId: string,
  blocks: Parameters<typeof appendBlocks>[1],
  mode: 'append' | 'replace' = 'append',
) {
  const c = await openDoc(s, pageId);
  (mode === 'append' ? appendBlocks : replaceBlocks)(c.doc, blocks);
  return c;
}

test.describe('LINK-01 사람 멘션', () => {
  test('LINK-01 자동완성: 이름·영문 이름·부서로 사람 검색, 페이지·날짜도 함께, 볼 수 없는 사람 표시', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `멘션 ${uniq()}`);
    const byName = (
      await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent('강동')}&pageId=${p.id}`)
    ).body;
    expect(byName.users.map((u: any) => u.name)).toContain('강동욱');
    const byEn = (await owner.call('GET', `/mentions/suggest?q=Dongwook&pageId=${p.id}`)).body;
    expect(byEn.users.map((u: any) => u.name)).toContain('강동욱');
    const byDept = (
      await owner.call(
        'GET',
        `/mentions/suggest?q=${encodeURIComponent('생산관리')}&pageId=${p.id}`,
      )
    ).body;
    expect(byDept.users.map((u: any) => u.name)).toEqual(expect.arrayContaining(['박민수']));
    expect(byDept.users.find((u: any) => u.name === '박민수').canView).toBe(false);
    expect(byName.users.find((u: any) => u.name === '강동욱').canView).toBe(true);
    const other = await createPage(owner, { teamspaceId: ts.id }, `멘션후보 ${uniq()}`);
    const pg = (
      await owner.call(
        'GET',
        `/mentions/suggest?q=${encodeURIComponent(other.title)}&pageId=${p.id}`,
      )
    ).body;
    expect(pg.pages.map((x: any) => x.id)).toContain(other.id);
    const dates = (await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent('내일')}`))
      .body.dates;
    expect(dates.some((d: any) => d.kind === 'tomorrow')).toBe(true);
  });

  test('LINK-01 멘션된 사람에게 알림, 볼 수 없는 사람에게는 보내지 않고, 같은 세션 중복 멘션은 1번', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `멘션알림 ${uniq()}`);
    const c = await writeDoc(owner, p.id, [
      {
        type: 'paragraph',
        parts: ['안녕 ', { mention: { kind: 'user', id: uid('kang.dongwook'), label: '강동욱' } }],
      },
      {
        type: 'paragraph',
        parts: ['또 ', { mention: { kind: 'user', id: uid('kang.dongwook'), label: '강동욱' } }],
      },
      {
        type: 'paragraph',
        parts: ['밖 ', { mention: { kind: 'user', id: uid('park.minsu'), label: '박민수' } }],
      },
    ]);
    await until(
      async () => (await notis(member, p.id)).some((n) => n.type === 'mention'),
      15_000,
      'mention noti',
    );
    await sleep(3000);
    appendBlocks(c.doc, [
      {
        type: 'paragraph',
        parts: ['세 번째 ', { mention: { kind: 'user', id: uid('kang.dongwook') } }],
      },
    ]);
    await sleep(4000);
    expect((await notis(member, p.id)).filter((n) => n.type === 'mention')).toHaveLength(1);
    expect(await notis(outsider, p.id)).toHaveLength(0);
    c.destroy();
  });
});

test.describe('LINK-02 페이지 멘션 · 링크', () => {
  test('LINK-02 표시는 대상의 현재 제목, 볼 수 없으면 "접근 권한 없는 페이지", 휴지통이면 취소선', async ({
    page,
  }) => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `대상 ${uniq()}`);
    const trashed = await createPage(owner, { teamspaceId: ts.id }, `지울대상 ${uniq()}`);
    const secretTs = await createTeamspace(owner, { name: `비밀 ${uniq()}`, visibility: 'closed' });
    const secret = await createPage(owner, { teamspaceId: secretTs.id }, `비밀대상 ${uniq()}`);
    const host = await createPage(owner, { teamspaceId: ts.id }, `링크모음 ${uniq()}`);
    const c = await writeDoc(owner, host.id, [
      {
        type: 'paragraph',
        parts: ['A ', { mention: { kind: 'page', id: target.id, label: '옛 이름' } }],
      },
      {
        type: 'paragraph',
        parts: ['B ', { mention: { kind: 'page', id: secret.id, label: secret.title } }],
      },
      {
        type: 'paragraph',
        parts: ['C ', { mention: { kind: 'page', id: trashed.id, label: trashed.title } }],
      },
      { type: 'pageRef', pageId: target.id },
    ]);
    await until(async () => textOf(await stored(owner, host.id)).includes('C '), 10_000, 'saved');
    c.destroy();
    await owner.call('DELETE', `/pages/${trashed.id}`);
    // 대상 제목을 바꾼다
    const t = await openDoc(owner, target.id);
    t.doc.getText('title').insert(t.doc.getText('title').length, ' 새이름');
    await until(
      async () => (await owner.call('GET', `/pages/${target.id}`)).body.title.endsWith('새이름'),
      10_000,
      'title',
    );
    t.destroy();
    await loginUi(page, 'kang.dongwook', `p/${host.id}`);
    const ed = body(page);
    await expect(ed).toContainText(`${target.title} 새이름`);
    await expect(ed).not.toContainText('옛 이름');
    await expect(ed).toContainText('접근 권한 없는 페이지');
    await expect(ed).not.toContainText(secret.title);
    const struck = ed
      .locator('s, del, [class*=line-through], [style*=line-through]')
      .filter({ hasText: trashed.title });
    await expect(
      struck.or(ed.locator('[data-state="trashed"], [data-trashed="true"]')),
    ).toHaveCount(1);
  });

  test('LINK-02 [[ 자동완성으로 인라인 링크, /link로 페이지 링크 블록', async ({ page }) => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `링크대상 ${uniq()}`);
    const p = await createPage(owner, { teamspaceId: ts.id }, `링크쓰기 ${uniq()}`);
    await loginUi(page, 'jung.hyejin', `p/${p.id}`);
    await expect(page.getByRole('banner', { name: '상단 바' }).getByText('저장됨')).toBeVisible();
    await body(page).click();
    await page.keyboard.type('[[링크대상');
    await page
      .getByRole('option', { name: new RegExp(target.title) })
      .first()
      .click();
    await page.keyboard.press('Enter');
    await page.keyboard.type('/link');
    await page
      .getByRole('listbox', { name: '블록 추가' })
      .getByRole('option', { name: /^페이지 링크/ })
      .click();
    await page.keyboard.type('링크대상');
    await page
      .getByRole('option', { name: new RegExp(target.title) })
      .first()
      .click();
    await expect
      .poll(async () => JSON.stringify(await stored(owner, p.id)), { timeout: 10_000 })
      .toContain('pageRef');
    const doc = JSON.stringify(await stored(owner, p.id));
    expect(doc).toContain(`"kind":"page"`);
    expect(doc.split(target.id).length - 1).toBeGreaterThanOrEqual(2);
  });
});

test.describe('LINK-03 · LINK-04', () => {
  test('LINK-03 @오늘·@내일·@2026-12-24 날짜 멘션, 사용자 시간대 표시', async () => {
    const r = (await owner.call('GET', `/mentions/suggest?q=2026-12-24`)).body.dates;
    expect(r.map((d: any) => d.date)).toContain('2026-12-24');
    const today = (
      await owner.call('GET', `/mentions/suggest?q=${encodeURIComponent('오늘')}`)
    ).body.dates.find((d: any) => d.kind === 'today');
    const kst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    expect(today.date).toBe(kst); // 정혜진 시간대 Asia/Seoul
  });

  test('LINK-04 백링크: 언급한 페이지 제목·경로·구절, 볼 수 없는 페이지는 빼고, 링크를 지우면 10초 안에 사라진다', async () => {
    const target = await createPage(owner, { teamspaceId: ts.id }, `백링크대상 ${uniq()}`);
    const a = await createPage(owner, { teamspaceId: ts.id }, `언급A ${uniq()}`);
    const hiddenTs = await createTeamspace(owner, {
      name: `백링크비밀 ${uniq()}`,
      visibility: 'closed',
    });
    const b = await createPage(owner, { teamspaceId: hiddenTs.id }, `언급B ${uniq()}`);
    const ca = await writeDoc(owner, a.id, [
      {
        type: 'paragraph',
        parts: ['여기서 ', { mention: { kind: 'page', id: target.id } }, ' 를 참고'],
      },
    ]);
    const cb = await writeDoc(owner, b.id, [
      { type: 'paragraph', parts: ['비밀 구절 ', { mention: { kind: 'page', id: target.id } }] },
    ]);
    await until(
      async () => (await owner.call('GET', `/pages/${target.id}/backlinks`)).body.total === 2,
      15_000,
      'backlinks',
    );
    const mine = (await owner.call('GET', `/pages/${target.id}/backlinks`)).body;
    const itemA = mine.items.find((x: any) => JSON.stringify(x).includes(a.id));
    test.info().annotations.push({
      type: 'note',
      description: `backlink item ${JSON.stringify(itemA).slice(0, 300)}`,
    });
    expect(JSON.stringify(itemA)).toContain(a.title);
    expect(JSON.stringify(itemA.snippets)).toContain('여기서');
    const theirs = (await member.call('GET', `/pages/${target.id}/backlinks`)).body;
    expect(theirs.total).toBe(1);
    expect(JSON.stringify(theirs)).not.toContain(b.id);
    expect(JSON.stringify(theirs)).not.toContain('비밀 구절');
    replaceBlocks(ca.doc, [{ type: 'paragraph', parts: ['링크 지움'] }]);
    const t0 = Date.now();
    await until(
      async () => (await member.call('GET', `/pages/${target.id}/backlinks`)).body.total === 0,
      12_000,
      'removed',
    );
    test.info().annotations.push({
      type: 'metric',
      description: `링크 삭제 → 백링크 제거 ${Date.now() - t0}ms`,
    });
    expect(Date.now() - t0).toBeLessThan(10_000 + 2_000);
    ca.destroy();
    cb.destroy();
  });
});

test.describe('CMT-01~03 댓글', () => {
  test('CMT-01 텍스트 선택 후 Ctrl+Shift+M 인라인 댓글, 범위 강조와 스레드, 범위가 지워지면 "원문이 삭제됨"', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `인라인댓글 ${uniq()}`);
    const w = await writeDoc(owner, p.id, [
      { type: 'paragraph', parts: ['앞부분 대상문구 뒷부분'] },
    ]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('대상문구'),
      10_000,
      'saved',
    );
    await loginUi(page, 'kang.dongwook', `p/${p.id}`);
    await expect(page.getByRole('banner', { name: '상단 바' }).getByText('저장됨')).toBeVisible();
    await body(page).getByText('앞부분 대상문구 뒷부분').click();
    await page.keyboard.press('End');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+m');
    await expect(page.getByRole('textbox', { name: '새 댓글' })).toBeFocused();
    await page.keyboard.type('인라인 의견');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await member.call('GET', `/pages/${p.id}/comments`)).body.items.length)
      .toBe(1);
    const th = (await member.call('GET', `/pages/${p.id}/comments`)).body.items[0];
    expect(th.kind).toBe('inline');
    expect(th.anchor.quote).toBe('대상문구');
    await expect(
      body(page)
        .locator('[data-comment-thread], .libro-comment, mark')
        .filter({ hasText: '대상문구' })
        .first(),
    ).toBeVisible();
    await expect(page.getByText('인라인 의견')).toBeVisible();
    // 다른 사람이 앞에 글을 넣어도 범위가 따라간다
    const Y = await import('yjs');
    const frag = w.doc.getXmlFragment('default');
    const para = frag
      .toArray()
      .find((n) => n instanceof Y.XmlElement && n.toString().includes('대상문구')) as InstanceType<
      typeof Y.XmlElement
    >;
    (para.get(0) as InstanceType<typeof Y.XmlText>).insert(0, '추가된 앞글 ');
    await expect(body(page)).toContainText('추가된 앞글');
    await expect(
      body(page)
        .locator('[data-comment-thread], .libro-comment, mark')
        .filter({ hasText: '대상문구' })
        .first(),
    ).toHaveText('대상문구');
    // 범위 텍스트를 모두 지움
    const txt = para.get(0) as InstanceType<typeof Y.XmlText>;
    const s = txt.toString().indexOf('대상문구');
    txt.delete(s, 4);
    await expect(page.getByText('원문이 삭제됨')).toBeVisible({ timeout: 10_000 });
    w.destroy();
  });

  test('CMT-01 블록 댓글·페이지 댓글(CMT-02), 댓글 권한 이상만 쓴다', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `블록댓글 ${uniq()}`);
    const w = await writeDoc(owner, p.id, [{ type: 'paragraph', parts: ['블록 본문'] }]);
    await until(
      async () => textOf(await stored(owner, p.id)).includes('블록 본문'),
      10_000,
      'saved',
    );
    const blockId = (await stored(owner, p.id)).content!.find((n) =>
      JSON.stringify(n).includes('블록 본문'),
    )!.attrs.blockId;
    const b = await member.call('POST', `/pages/${p.id}/comments`, {
      kind: 'block',
      blockId,
      body: cdoc('블록 의견'),
    });
    expect(b.status).toBe(201);
    expect(b.body.thread.anchor.blockId).toBe(blockId);
    const pg = await member.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('페이지 의견'),
    });
    expect(pg.body.thread.kind).toBe('page');
    // 보기 권한(공개 팀스페이스 비멤버)
    const open = await createTeamspace(owner, {
      name: `댓글권한 ${uniq()}`,
      visibility: 'open',
      nonmemberRole: 'view',
    });
    const op = await createPage(owner, { teamspaceId: open.id }, '보기만');
    expect((await outsider.call('GET', `/pages/${op.id}`)).body.myRole).toBe('view');
    expect(
      (await outsider.call('POST', `/pages/${op.id}/comments`, { kind: 'page', body: cdoc('x') }))
        .status,
    ).toBe(403);
    await owner.call('PATCH', `/teamspaces/${open.id}`, { nonmemberRole: 'comment' });
    expect(
      (
        await outsider.call('POST', `/pages/${op.id}/comments`, {
          kind: 'page',
          body: cdoc('이제 됨'),
        })
      ).status,
    ).toBe(201);
    w.destroy();
  });

  test('CMT-03 답글·서식·멘션, 자기 댓글 편집(편집됨)·삭제, 전체 권한자는 남의 댓글 삭제, 해결·다시 열기, 실시간', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `답글 ${uniq()}`);
    const rt = await openRt(owner);
    await owner.call('PUT', `/pages/${p.id}/follow`);
    const rich = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' ' },
            { type: 'mention', attrs: { kind: 'user', id: uid('yoon.seoyeon'), label: '윤서연' } },
          ],
        },
      ],
    };
    const c1 = await member.call('POST', `/pages/${p.id}/comments`, { kind: 'page', body: rich });
    expect(c1.status).toBe(201);
    const threadId = c1.body.thread.id;
    await until(
      () => JSON.stringify(rt.events).includes(c1.body.comment.id),
      5_000,
      'comment.created rt',
    );
    const reply = await member2.call('POST', `/pages/${p.id}/comments`, {
      threadId,
      body: cdoc('답글입니다'),
    });
    expect(reply.status).toBe(201);
    // 편집
    const ed = await member.call('PATCH', `/comments/${c1.body.comment.id}`, {
      body: cdoc('고친 댓글'),
    });
    expect(ed.status).toBe(200);
    expect(JSON.stringify(ed.body)).toMatch(/editedAt|edited/);
    // 남의 댓글 편집·삭제 불가(멤버 edit), 전체 권한자(소유자)는 삭제 가능
    expect(
      (await member2.call('PATCH', `/comments/${c1.body.comment.id}`, { body: cdoc('x') })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await member2.call('DELETE', `/comments/${c1.body.comment.id}`)).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await owner.call('DELETE', `/comments/${reply.body.comment.id}`)).status).toBe(200);
    // 해결·다시 열기
    expect((await member.call('POST', `/comment-threads/${threadId}/resolve`)).status).toBe(200);
    expect(
      (await member.call('GET', `/pages/${p.id}/comments?status=resolved`)).body.items.map(
        (t: any) => t.id,
      ),
    ).toContain(threadId);
    expect(
      (await member.call('GET', `/pages/${p.id}/comments?status=open`)).body.items.map(
        (t: any) => t.id,
      ),
    ).not.toContain(threadId);
    expect((await member.call('POST', `/comment-threads/${threadId}/reopen`)).status).toBe(200);
    expect(
      (await member.call('GET', `/pages/${p.id}/comments?status=open`)).body.items.map(
        (t: any) => t.id,
      ),
    ).toContain(threadId);
    rt.close();
  });
});

test.describe('NOTI-01~03 알림', () => {
  test('NOTI-01 답글·팔로우 댓글 알림, 1시간 안 같은 종류는 묶음, 읽음·모두 읽음, 안 읽은 수 실시간', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `알림묶음 ${uniq()}`); // 만든 사람 자동 팔로우(NOTI-02)
    const rt = await openRt(owner);
    const before = (await owner.call('GET', '/notifications/unread-count')).body.count;
    await member.call('POST', `/pages/${p.id}/comments`, { kind: 'page', body: cdoc('첫 댓글') });
    await member2.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('둘째 댓글'),
    });
    await until(
      async () =>
        (await notis(owner, p.id)).some(
          (n) =>
            n.type === 'comment_on_followed' &&
            (n.actors?.length ?? n.actorIds?.length ?? n.actorCount) >= 2,
        ),
      15_000,
      'grouped',
    );
    const grouped = (await notis(owner, p.id)).filter((n) => n.type === 'comment_on_followed');
    expect(grouped).toHaveLength(1);
    await until(
      () =>
        rt.events.some(
          (e) => e.type === 'notification.created' || e.type === 'notification.updated',
        ),
      5_000,
      'rt noti',
    );
    expect((await owner.call('GET', '/notifications/unread-count')).body.count).toBe(before + 1);
    // 답글 알림(내 댓글에 답글)
    const mine = await member.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('내 댓글'),
    });
    await member2.call('POST', `/pages/${p.id}/comments`, {
      threadId: mine.body.thread.id,
      body: cdoc('답글'),
    });
    await until(
      async () => (await notis(member, p.id)).some((n) => n.type === 'comment_reply'),
      15_000,
      'reply noti',
    );
    // 읽음
    const id = grouped[0].id;
    const rd = await owner.call('POST', '/notifications/read', { ids: [id] });
    expect(rd.body.updated).toBe(1);
    await owner.call('POST', '/notifications/read', { all: true });
    expect((await owner.call('GET', '/notifications/unread-count')).body.count).toBe(0);
    rt.close();
  });

  test('NOTI-01 권한을 잃은 페이지의 알림은 제목 없이 "접근할 수 없는 페이지"', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `잃을알림 ${uniq()}`);
    const c = await writeDoc(owner, p.id, [
      { type: 'paragraph', parts: [{ mention: { kind: 'user', id: uid('yoon.seoyeon') } }] },
    ]);
    await until(
      async () => (await notis(member2, p.id)).some((n) => n.type === 'mention'),
      15_000,
      'mention',
    );
    c.destroy();
    await owner.call('DELETE', `/teamspaces/${ts.id}/members/${uid('yoon.seoyeon')}`);
    try {
      const n = (await notis(member2, p.id))[0];
      expect(n.accessible).toBe(false);
      expect(JSON.stringify(n)).not.toContain(p.title);
      await loginUi(page, 'yoon.seoyeon', 'inbox');
      await expect(page.getByRole('main')).toContainText('접근할 수 없는 페이지');
      await expect(page.getByRole('main')).not.toContainText(p.title);
    } finally {
      await owner.call('POST', `/teamspaces/${ts.id}/members`, {
        members: [{ subjectType: 'user', subjectId: uid('yoon.seoyeon') }],
      });
    }
  });

  test('NOTI-01 사이드바 알림함 안 읽은 개수, 클릭하면 페이지로 이동하고 읽음', async ({
    page,
  }) => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `알림클릭 ${uniq()}`);
    await member.call('POST', '/notifications/read', { all: true });
    await loginUi(page, 'kang.dongwook');
    const c = await writeDoc(owner, p.id, [
      {
        type: 'paragraph',
        parts: ['확인 ', { mention: { kind: 'user', id: uid('kang.dongwook') } }],
      },
    ]);
    await until(
      async () => (await member.call('GET', '/notifications/unread-count')).body.count >= 1,
      15_000,
      'api unread',
    );
    const inbox = page
      .getByRole('navigation', { name: '사이드바' })
      .getByRole('button', { name: /알림함/ });
    // 새로 고치지 않고 실시간으로 개수가 붙는다
    const live = await expect(inbox)
      .toHaveAccessibleName(/안 읽은 알림 1개/, { timeout: 10_000 })
      .then(
        () => true,
        () => false,
      );
    if (!live) {
      await page.reload();
      const afterReload = await expect(inbox)
        .toHaveAccessibleName(/안 읽은 알림 1개/, { timeout: 10_000 })
        .then(
          () => true,
          () => false,
        );
      throw new Error(`안 읽은 개수가 실시간으로 붙지 않음(새로 고친 뒤 표시: ${afterReload})`);
    }
    await inbox.click();
    await page
      .getByText(/나를 멘션했습니다/)
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/p/${p.id}`));
    await expect
      .poll(async () => (await member.call('GET', '/notifications/unread-count')).body.count)
      .toBe(0);
    c.destroy();
  });

  test('NOTI-02 편집·댓글·멘션하면 자동 팔로우, 해제하면 팔로우 댓글 알림이 오지 않는다', async () => {
    const p = await createPage(owner, { teamspaceId: ts.id }, `팔로우 ${uniq()}`);
    await member.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('댓글 달면 팔로우'),
    });
    expect((await member.call('GET', `/pages/${p.id}`)).body.following).toBe(true);
    const e = await writeDoc(member2, p.id, [{ type: 'paragraph', parts: ['편집하면 팔로우'] }]);
    await until(
      async () => (await member2.call('GET', `/pages/${p.id}`)).body.following === true,
      15_000,
      'edit follow',
    );
    e.destroy();
    expect((await member.call('DELETE', `/pages/${p.id}/follow`)).body.following).toBe(false);
    await member.call('POST', '/notifications/read', { all: true });
    await owner.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('해제 뒤 댓글'),
    });
    await sleep(4000);
    expect(
      (await notis(member, p.id)).filter((n) => n.type === 'comment_on_followed' && !n.readAt),
    ).toHaveLength(0);
    expect((await notis(member2, p.id)).some((n) => n.type === 'comment_on_followed')).toBe(true);
  });

  test('NOTI-03 10분 동안 안 읽은 멘션은 이메일(제목·요약만, 앱 링크), 30분 안의 알림은 한 통', async () => {
    test.setTimeout(240_000);
    const since = new Date(Date.now() - 1000);
    await member.call('PUT', '/me/notification-settings', { email: 'all' });
    // 30분 묶음 창을 비운다(이전 실행의 발송 기록을 31분 전으로, e2e DB 시각 조작)
    psql(
      `UPDATE email_digests SET sent_at = now() - interval '31 minutes' WHERE user_id='${uid('kang.dongwook')}'`,
    );
    const p = await createPage(
      owner,
      { teamspaceId: ts.id },
      `메일 <b>http://evil.example</b> ${uniq()}`,
    );
    const long = '긴 본문 '.repeat(200);
    const c = await writeDoc(owner, p.id, [
      { type: 'paragraph', parts: [long, { mention: { kind: 'user', id: uid('kang.dongwook') } }] },
    ]);
    await until(
      async () => (await notis(member, p.id)).some((n) => n.type === 'mention'),
      15_000,
      'mention',
    );
    const r2 = await member2.call('POST', `/pages/${p.id}/comments`, {
      kind: 'page',
      body: cdoc('두번째 알림용'),
    });
    void r2;
    // 시각 조작: 안 읽은 알림을 11분 전으로(e2e DB)
    psql(
      `UPDATE notifications SET updated_at = now() - interval '11 minutes', created_at = now() - interval '11 minutes' WHERE user_id='${uid('kang.dongwook')}' AND read_at IS NULL AND emailed_at IS NULL`,
    );
    await until(
      async () => (await mailsTo(email('kang.dongwook'), since)).length > 0,
      150_000,
      'mail',
    );
    const mails = await mailsTo(email('kang.dongwook'), since);
    expect(mails).toHaveLength(1);
    const m = await mailBody(mails[0]!.ID);
    test.info().annotations.push({ type: 'note', description: `메일 제목: ${m.Subject}` });
    test.info().annotations.push({
      type: 'note',
      description: `메일 본문(앞 400자): ${(m.Text || m.HTML).slice(0, 400)}`,
    });
    expect(m.Text + m.HTML).toContain(`p/${p.id}`);
    // 링크는 앱 URL이어야 한다: base path(/code/ports/5290/) 아래 화면이면 그 경로를 포함해야 열린다
    expect(m.Text + m.HTML).toContain(`${BASE_URL}p/${p.id}`);
    expect(m.Text).not.toContain(long.slice(0, 600));
    expect(m.HTML).not.toMatch(/href="https?:\/\/evil\.example/);
    expect(m.HTML).not.toContain('<b>http');
    c.destroy();
  });

  test('NOTI-03 설정 > 알림: 이메일 끄기면 보내지 않는다, 허용 도메인 밖 주소로는 보내지 않는다', async () => {
    test.setTimeout(240_000);
    const since = new Date(Date.now() - 1000);
    await member2.call('PUT', '/me/notification-settings', { email: 'off' });
    expect((await member2.call('GET', '/me/notification-settings')).body.email).toBe('off');
    const p = await createPage(owner, { teamspaceId: ts.id }, `메일끔 ${uniq()}`);
    const c = await writeDoc(owner, p.id, [
      { type: 'paragraph', parts: [{ mention: { kind: 'user', id: uid('yoon.seoyeon') } }] },
    ]);
    await until(
      async () => (await notis(member2, p.id)).some((n) => n.type === 'mention'),
      15_000,
      'mention',
    );
    psql(
      `UPDATE notifications SET updated_at = now() - interval '11 minutes' WHERE user_id='${uid('yoon.seoyeon')}' AND read_at IS NULL AND emailed_at IS NULL`,
    );
    await until(
      () =>
        psql(
          `SELECT count(*) FROM notifications WHERE user_id='${uid('yoon.seoyeon')}' AND page_id='${p.id}' AND emailed_at IS NOT NULL`,
        ) !== '0',
      150_000,
      'processed',
    );
    expect(await mailsTo(email('yoon.seoyeon'), since)).toHaveLength(0);
    await member2.call('PUT', '/me/notification-settings', { email: 'all' });
    c.destroy();
    test.info().annotations.push({
      type: 'note',
      description: `허용 도메인: ${process.env.LIBRO_MAIL_ALLOWED_DOMAINS} (시드 계정은 모두 sae-a.test라 도메인 밖 수신자는 만들지 못함 — 단위 테스트 범위)`,
    });
  });
});
