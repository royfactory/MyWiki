import { createPage, createTeamspace, email, loginApi, loginUi, uniq } from '../support/api';
import { expect, psql, test } from '../support/fixtures';
import { mailsTo } from '../support/mail';
import { until } from '../support/realtime';

// VRF-02 검토 기한 알림 — worker cron(10분 간격)을 그대로 기다린다(시각 조작: 만료일을 7일 뒤·지난 날로)
test('VRF-02 만료 14일 전·만료 당일 검증자에게 알림(알림함+이메일), 알림에서 다시 검증', async ({
  page,
}) => {
  test.setTimeout(16 * 60_000);
  const s = await loginApi('lim.junho');
  const ts = await createTeamspace(s, { name: `VRF크론 ${uniq()}` });
  const soon = await createPage(s, { teamspaceId: ts.id }, `곧만료 ${uniq()}`);
  const past = await createPage(s, { teamspaceId: ts.id }, `만료됨 ${uniq()}`);
  for (const p of [soon, past])
    expect(
      (await s.call('PUT', `/pages/${p.id}/verification`, { expiresInMonths: 1 })).status,
    ).toBe(200);
  psql(
    `UPDATE page_verifications SET expires_at = now() + interval '7 days', notified_14d_at = NULL, notified_due_at = NULL WHERE page_id='${soon.id}'`,
  );
  psql(
    `UPDATE page_verifications SET expires_at = now() - interval '1 hour', notified_14d_at = NULL, notified_due_at = NULL WHERE page_id='${past.id}'`,
  );
  const t0 = Date.now();
  const types = async () =>
    ((await s.call('GET', '/notifications?limit=100')).body.items as any[])
      .filter((n) => n.pageId === soon.id || n.pageId === past.id)
      .map((n) => `${n.type}:${n.pageId === soon.id ? 'soon' : 'past'}`);
  await until(
    async () => {
      const t = await types();
      return t.includes('review_due:soon') && t.includes('review_expired:past');
    },
    12 * 60_000,
    'review notifications',
  );
  test.info().annotations.push({
    type: 'metric',
    description: `cron 알림까지 ${Math.round((Date.now() - t0) / 1000)}초`,
  });
  // 이메일: 10분 미읽음 → 시각 조작
  const since = new Date(Date.now() - 1000);
  psql(
    `UPDATE email_digests SET sent_at = now() - interval '31 minutes' WHERE user_id=(SELECT id FROM users WHERE email='${email('lim.junho')}')`,
  );
  psql(
    `UPDATE notifications SET updated_at = now() - interval '11 minutes' WHERE page_id IN ('${soon.id}','${past.id}') AND read_at IS NULL`,
  );
  await until(
    async () => (await mailsTo(email('lim.junho'), since)).length > 0,
    150_000,
    'review mail',
  );
  // 알림에서 다시 검증
  await loginUi(page, 'lim.junho');
  await page
    .getByRole('navigation', { name: '사이드바' })
    .getByRole('button', { name: /알림함/ })
    .click();
  const item = page.getByText(/검토 기한이 다가옵니다/).first();
  await expect(item).toBeVisible();
  const again = page.getByRole('button', { name: `‘${soon.title}’ 다시 검증` });
  await expect(again).toBeVisible();
  await again.click();
  await expect
    .poll(
      async () =>
        new Date((await s.call('GET', `/pages/${soon.id}`)).body.verification.expiresAt).getTime() -
        Date.now(),
    )
    .toBeGreaterThan(20 * 86400_000);
  await s.dispose();
});
