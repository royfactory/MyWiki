import {
  createPage,
  createTeamspace,
  email,
  loginApi,
  loginUi,
  uniq,
  type Session,
} from '../support/api';
import { expect, psql, test } from '../support/fixtures';
import { mailBody, mailsTo } from '../support/mail';
import { openDoc, sleep, until } from '../support/realtime';
import { appendBlocks, cdoc } from '../support/ydoc';

// QA 5차 — NOTI-03 "멘션만"·사용자 문자열 처리, PERM-06 이메일 경로(권한을 잃으면 보내지 않음), 설정 > 알림 화면
const uid = (h: string) => psql(`SELECT id FROM users WHERE email='${email(h)}'`);
const A = 'han.yuna'; // 멘션만
const B = 'lim.junho'; // 전체 — 긴 댓글 요약
const C = 'kang.dongwook'; // 전체 — 메일 전에 권한을 잃는다
let owner: Session; // 서지후
let sa: Session;
let sb: Session;
let sc: Session;
test.beforeAll(async () => {
  owner = await loginApi('seo.jihoo');
  sa = await loginApi(A);
  sb = await loginApi(B);
  sc = await loginApi(C);
});
test.afterAll(async () => {
  for (const s of [sa, sb, sc]) await s?.call('PUT', '/me/notification-settings', { email: 'all' });
  for (const s of [owner, sa, sb, sc]) await s?.dispose();
});

test('NOTI-03 PERM-06 "멘션만"은 멘션만 메일, 메일 요약은 200자에서 자르고 링크가 되지 않게, 메일 전에 권한을 잃은 페이지는 보내지 않는다', async () => {
  test.setTimeout(300_000);
  const since = new Date(Date.now() - 1000);
  for (const h of [A, B, C])
    psql(
      `UPDATE email_digests SET sent_at = now() - interval '31 minutes' WHERE user_id='${uid(h)}'`,
    );
  expect(
    (await sa.call('PUT', '/me/notification-settings', { email: 'mentions' })).status,
  ).toBeLessThan(300);
  for (const s of [sb, sc])
    expect(
      (await s.call('PUT', '/me/notification-settings', { email: 'all' })).status,
    ).toBeLessThan(300);
  for (const s of [sa, sb, sc]) await s.call('POST', '/notifications/read', { all: true });
  const ts = await createTeamspace(owner, { name: `QA5 메일 ${uniq()}`, visibility: 'closed' });
  await owner.call('POST', `/teamspaces/${ts.id}/members`, {
    members: [A, B, C].map((h) => ({ subjectType: 'user', subjectId: uid(h) })),
  });
  const followed = await createPage(owner, { teamspaceId: ts.id }, `팔로우메일 ${uniq()}`);
  const mentionPage = await createPage(owner, { teamspaceId: ts.id }, `멘션메일 ${uniq()}`);
  const lostPage = await createPage(owner, { teamspaceId: ts.id }, `잃을메일 ${uniq()}`);
  // 답글 알림(comment_reply, 메일 대상): A·B가 댓글을 달고 서지후가 긴 답글(앞에 주소, 200자 뒤에 표시 글자)
  // (팔로우 페이지 새 댓글 알림은 메일 대상이 아니다 — EMAIL_NOTIFICATION_TYPES)
  const longText = `http://evil.example/x www.evil.example 확인 ${'가'.repeat(220)} 잘려야할끝표시`;
  for (const s of [sa, sb]) {
    const c = await s.call('POST', `/pages/${followed.id}/comments`, {
      kind: 'page',
      body: cdoc('내 댓글'),
    });
    expect(c.status).toBe(201);
    const r = await owner.call('POST', `/pages/${followed.id}/comments`, {
      threadId: c.body.thread.id,
      body: cdoc(longText),
    });
    expect(r.status).toBe(201);
  }
  const dm = await openDoc(owner, mentionPage.id);
  appendBlocks(dm.doc, [
    { type: 'paragraph', parts: ['확인 부탁 ', { mention: { kind: 'user', id: uid(A) } }] },
  ]);
  const dl = await openDoc(owner, lostPage.id);
  appendBlocks(dl.doc, [
    { type: 'paragraph', parts: ['볼 수 없게 될 ', { mention: { kind: 'user', id: uid(C) } }] },
  ]);
  const unread = async (s: Session, pageId: string) =>
    ((await s.call('GET', '/notifications?limit=100')).body.items as any[]).filter(
      (n) => n.pageId === pageId && !n.readAt,
    );
  await until(
    async () =>
      (await unread(sa, mentionPage.id)).length > 0 && (await unread(sa, followed.id)).length > 0,
    20_000,
    'A notis',
  );
  await until(async () => (await unread(sb, followed.id)).length > 0, 20_000, 'B noti');
  await until(async () => (await unread(sc, lostPage.id)).length > 0, 20_000, 'C noti');
  dm.destroy();
  dl.destroy();
  // C는 메일이 나가기 전에 팀스페이스에서 빠진다
  await owner.call('DELETE', `/teamspaces/${ts.id}/members/${uid(C)}`);
  const ids = [A, B, C].map((h) => `'${uid(h)}'`).join(',');
  psql(
    `UPDATE notifications SET updated_at = now() - interval '11 minutes', created_at = now() - interval '11 minutes' WHERE user_id IN (${ids}) AND read_at IS NULL AND emailed_at IS NULL`,
  );
  const pending = () =>
    Number(
      psql(
        `SELECT count(*) FROM notifications WHERE user_id IN (${ids}) AND page_id IN ('${followed.id}','${mentionPage.id}','${lostPage.id}') AND type IN ('mention','comment_reply') AND emailed_at IS NULL`,
      ),
    );
  await until(() => pending() === 0, 150_000, 'all emailed/skipped');
  await sleep(3_000);
  // A(멘션만): 멘션 메일 1통, 답글 알림은 메일로 보내지 않는다
  const ma = await mailsTo(email(A), since);
  expect(ma, JSON.stringify(ma.map((m) => m.Subject))).toHaveLength(1);
  const ba = await mailBody(ma[0]!.ID);
  expect(ba.Text + ba.HTML).toContain(`p/${mentionPage.id}`);
  expect(ba.Text + ba.HTML).not.toContain(`p/${followed.id}`);
  // B: 요약은 200자에서 잘리고, 주소는 링크가 되지 않는다
  const mb = await mailsTo(email(B), since);
  expect(mb).toHaveLength(1);
  const bb = await mailBody(mb[0]!.ID);
  test
    .info()
    .annotations.push({ type: 'note', description: `B 메일 본문: ${bb.Text.slice(0, 500)}` });
  expect(bb.Text).toContain('evil');
  expect(bb.Text).not.toContain('잘려야할끝표시');
  expect(bb.Text).not.toContain('http://evil.example');
  expect(bb.Text).not.toContain('www.evil.example');
  expect(bb.HTML).not.toMatch(/href="[^"]*evil/);
  // C: 권한을 잃은 페이지의 알림은 메일로 보내지 않는다(제목도 없음)
  const mc = await mailsTo(email(C), since);
  for (const m of mc) {
    const b = await mailBody(m.ID);
    expect(b.Text + b.HTML + b.Subject).not.toContain(lostPage.title);
  }
  expect(mc).toHaveLength(0);
});

test('NOTI-03 설정 > 알림: 이메일 끄기 / 멘션만 / 전체를 고르면 서버 설정에 저장되고 새로 고쳐도 같다', async ({
  page,
}) => {
  await loginUi(page, A, 'settings');
  await page.getByRole('tab', { name: '알림' }).click();
  const sel = page.getByRole('combobox', { name: '이메일 알림' });
  await expect(sel).toBeVisible();
  for (const [label, value] of [
    ['끄기', 'off'],
    ['멘션만', 'mentions'],
    ['전체 (멘션·답글·접근 요청·검토 기한)', 'all'],
  ] as const) {
    await sel.selectOption({ label });
    await expect
      .poll(async () => (await sa.call('GET', '/me/notification-settings')).body.email)
      .toBe(value);
  }
  await sel.selectOption({ label: '멘션만' });
  await expect
    .poll(async () => (await sa.call('GET', '/me/notification-settings')).body.email)
    .toBe('mentions');
  await page.reload();
  await page.getByRole('tab', { name: '알림' }).click();
  await expect(page.getByRole('combobox', { name: '이메일 알림' })).toHaveValue('mentions');
});
