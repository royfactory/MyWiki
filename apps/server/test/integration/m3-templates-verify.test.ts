import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import type * as Y from 'yjs';
import { createLogger } from '../../src/common/infra/logger.js';
import { m3CronTasks } from '../../src/jobs/cron.js';
import { createStorage } from '../../src/common/infra/providers.js';
import { todayIn } from '../../src/modules/templates/instantiate.js';
import { ensureBuiltinTemplates } from '../../src/modules/templates/templates.controller.js';
import { reviewReminders } from '../../src/modules/verifications/review-cron.js';
import { Publisher } from '../../src/realtime/publisher/publisher.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  openDoc,
  pageId,
  startHarness,
  until,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let ws: string;
let manager: Session; // 관리자
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let seo: Session; // 생산관리 멤버 (edit)
let kang: Session; // 영업, 생산관리 공개 비멤버 (view)
let lim: Session; // IT 보안 소유자
let worker: ReturnType<typeof createJobRunner>;
let prodTs: string;

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  [manager, park, choi, seo, kang, lim] = (await Promise.all(
    ['manager', 'park.minsu', 'choi.jiwon', 'seo.jihoo', 'kang.dongwook', 'lim.junho'].map((u) =>
      login(h, u),
    ),
  )) as [Session, Session, Session, Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
  prodTs = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '생산관리'`)).rows[0]
    .id;
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

const runJobs = () => worker.runner.runBatch(100);
const doc = async (pid: string) =>
  (
    await h.conn.pool.query(
      'SELECT text_content, content_json FROM page_documents WHERE page_id = $1',
      [pid],
    )
  ).rows[0];
const notes = async (uid: string, type: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at DESC',
      [uid, type],
    )
  ).rows;
const builtin = async (key: string, locale = 'ko') =>
  (
    await h.conn.pool.query(
      `SELECT id FROM templates WHERE scope = 'builtin' AND builtin_key = $1 AND locale = $2`,
      [key, locale],
    )
  ).rows[0].id as string;

describe('TPL-01 템플릿 갤러리·저장', () => {
  it('TPL-01 기본 템플릿 5종이 사용자 언어로, 관리 불가로 보인다', async () => {
    const r = await kang.api('GET', '/templates?scope=builtin');
    expect(r.status).toBe(200);
    expect(r.body.items.map((t: { name: string }) => t.name)).toEqual([
      '회의록',
      '주간 업무 보고',
      '기획서',
      '장애 보고서',
      '신규 입사자 온보딩',
    ]);
    expect(
      r.body.items.every(
        (t: { canManage: boolean; locale: string }) => !t.canManage && t.locale === 'ko',
      ),
    ).toBe(true);
    const en = await kang.api('GET', '/templates?scope=builtin&locale=en');
    expect(en.body.items[0].name).toBe('Meeting notes');
    const one = await kang.api('GET', `/templates/${r.body.items[0].id}`);
    expect(one.body.contentJson.type).toBe('doc');
    expect((await kang.api('GET', `/templates/${uuidv7()}`)).status).toBe(404);
  });

  it('TPL-01 기본 템플릿 동기화는 멱등이고 빠진 것은 되살리고 키 없는 옛 것은 지운다', async () => {
    await h.conn.pool.query(
      `DELETE FROM templates WHERE scope = 'builtin' AND builtin_key = 'incident' AND locale = 'en'`,
    );
    await h.conn.pool.query(
      `INSERT INTO templates (id, workspace_id, scope, name, locale, title, content_json) VALUES ($1, $2, 'builtin', '옛 템플릿', 'ko', '', '{"type":"doc"}')`,
      [uuidv7(), ws],
    );
    await ensureBuiltinTemplates(h.conn.db);
    await ensureBuiltinTemplates(h.conn.db);
    const { rows } = await h.conn.pool.query(
      `SELECT builtin_key FROM templates WHERE workspace_id = $1 AND scope = 'builtin'`,
      [ws],
    );
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.builtin_key)).toBe(true);
  });

  it('TPL-01 페이지를 범위별 템플릿으로 저장 (복사본), 범위 권한', async () => {
    const src = await pageId(h, '품질 관리 매뉴얼');
    expect(
      (await kang.api('POST', '/templates', { fromPageId: src, scope: 'user', name: 'x' })).status,
    ).toBe(403); // view
    const mine = await choi.api('POST', '/templates', {
      fromPageId: src,
      scope: 'user',
      name: '내 매뉴얼',
      description: '설명',
    });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({
      scope: 'user',
      name: '내 매뉴얼',
      title: '품질 관리 매뉴얼',
      canManage: true,
    });
    expect(JSON.stringify(mine.body.contentJson)).toContain('봉제 불량');
    expect((await kang.api('GET', `/templates/${mine.body.id}`)).status).toBe(404);
    expect(
      (await choi.api('POST', '/templates', { fromPageId: src, scope: 'workspace', name: 'w' }))
        .status,
    ).toBe(403);
    expect(
      (
        await manager.api('POST', '/templates', {
          fromPageId: await pageId(h, '회사 규정'),
          scope: 'workspace',
          name: '규정 양식',
        })
      ).status,
    ).toBe(201);
    expect(
      (await choi.api('POST', '/templates', { fromPageId: src, scope: 'teamspace', name: 't' }))
        .status,
    ).toBe(400);
    const ts = await choi.api('POST', '/templates', {
      fromPageId: src,
      scope: 'teamspace',
      teamspaceId: prodTs,
      name: '팀 매뉴얼',
    });
    expect(ts.status).toBe(201);
    // 팀스페이스 템플릿: 멤버만 보이고, 소유자는 관리할 수 있다
    expect((await kang.api('GET', `/templates/${ts.body.id}`)).status).toBe(404);
    expect((await seo.api('GET', `/templates/${ts.body.id}`)).body.canManage).toBe(false);
    expect((await seo.api('PATCH', `/templates/${ts.body.id}`, { name: 'x' })).status).toBe(403);
    expect(
      (await park.api('PATCH', `/templates/${ts.body.id}`, { name: '팀 매뉴얼 v2' })).body.name,
    ).toBe('팀 매뉴얼 v2');
    const all = await seo.api('GET', '/templates');
    const scopes = all.body.items.map((t: { scope: string }) => t.scope);
    expect(scopes).toEqual(expect.arrayContaining(['builtin', 'workspace', 'teamspace']));
    expect(scopes).not.toContain('user');
    expect((await seo.api('DELETE', `/templates/${ts.body.id}`)).status).toBe(403);
    expect((await choi.api('DELETE', `/templates/${ts.body.id}`)).status).toBe(204);
  });
});

describe('TPL-02 템플릿 적용', () => {
  it('TPL-02 빈 페이지면 채우고 변수({{오늘}}·{{나}})를 적용 시점 값으로', async () => {
    const p = await kang.api('POST', '/pages', { private: true });
    const pid = p.body.page.id;
    const r = await kang.api('POST', `/templates/${await builtin('meeting')}/apply`, {
      pageId: pid,
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('filled');
    const today = todayIn('Asia/Seoul');
    const page = await kang.api('GET', `/pages/${pid}`);
    expect(page.body.title).toBe(`${today} 회의록`);
    expect(page.body.icon).toEqual({ type: 'emoji', value: '📝' });
    const d = await doc(pid);
    expect(d.text_content).toContain('작성자: 강동욱');
    expect(d.text_content).not.toContain('{{');
  });

  it('TPL-02 내용이 있으면 하위 페이지로 만들고, 위치를 주면 거기 만든다, 권한 없으면 404/403', async () => {
    const target = await pageId(h, '바이어 목록');
    const r = await kang.api('POST', `/templates/${await builtin('weekly_report')}/apply`, {
      pageId: target,
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('created');
    expect(r.body.created.page.parentId).toBe(target);
    expect(r.body.created.page.title).toBe(`주간 업무 보고 (${todayIn('Asia/Seoul')})`);
    expect(JSON.stringify(r.body.created.page.contentJson)).toContain('보고자: 강동욱');
    const loc = await choi.api('POST', `/templates/${await builtin('proposal', 'en')}/apply`, {
      teamspaceId: prodTs,
    });
    expect(loc.body.created.page.teamspaceId).toBe(prodTs);
    expect(loc.body.created.page.title).toBe('Proposal');
    // view만 있는 페이지 → 403, 볼 수 없는 페이지 → 404
    expect(
      (
        await kang.api('POST', `/templates/${await builtin('meeting')}/apply`, {
          pageId: await pageId(h, '품질 관리 매뉴얼'),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await kang.api('POST', `/templates/${await builtin('meeting')}/apply`, {
          pageId: await pageId(h, '보안 정책'),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await kang.api('POST', `/templates/${await builtin('meeting')}/apply`, {
          pageId: target,
          private: true,
        })
      ).status,
    ).toBe(400);
  });

  it('TPL-02 링크는 그대로 둔다', async () => {
    const link = await pageId(h, '영업 매뉴얼');
    const tid = uuidv7();
    await h.conn.pool.query(
      `INSERT INTO templates (id, workspace_id, scope, owner_user_id, name, title, content_json) VALUES ($1, $2, 'user', $3, '링크', '링크 {{나}}', $4)`,
      [
        tid,
        ws,
        kang.userId,
        JSON.stringify({
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: '참고',
                  marks: [{ type: 'link', attrs: { href: `/p/${link}` } }],
                },
              ],
            },
          ],
        }),
      ],
    );
    const r = await kang.api('POST', `/templates/${tid}/apply`, { private: true });
    expect(r.body.created.page.title).toBe('링크 강동욱');
    expect(JSON.stringify(r.body.created.page.contentJson)).toContain(`/p/${link}`);
  });
});

describe('VRF-01 문서 검증', () => {
  it('VRF-01 full만 검증, 만료·배지·이벤트·검색 필터·감사 로그, 해제', async () => {
    const pid = await pageId(h, '불량 유형');
    expect((await choi.api('PUT', `/pages/${pid}/verification`, {})).status).toBe(403);
    expect(
      (await park.api('PUT', `/pages/${pid}/verification`, { expiresInMonths: 2 })).status,
    ).toBe(400);
    const rt = await connectRt(h, kang);
    const r = await park.api('PUT', `/pages/${pid}/verification`, { expiresInMonths: 3 });
    expect(r.status).toBe(200);
    expect(r.body.verification).toMatchObject({
      status: 'verified',
      verifiedBy: { id: park.userId },
      modifiedAfter: false,
    });
    const days = (new Date(r.body.verification.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(88);
    expect(days).toBeLessThan(93);
    await rt.waitFor(
      (f) =>
        f.t === 'ev' &&
        f.type === 'verification.changed' &&
        f.data.pageId === pid &&
        f.data.verification.status === 'verified',
    );
    rt.close();
    expect((await kang.api('GET', `/pages/${pid}`)).body.verification.status).toBe('verified');
    const s = await kang.api('POST', '/search', { q: '봉제', filters: { verifiedOnly: true } });
    expect(s.body.items.map((i: { page: { id: string } }) => i.page.id)).toEqual([pid]);
    // 기본 기간 = reviewMonths(6), 다른 검증자 지정
    const d = await park.api('PUT', `/pages/${pid}/verification`, { verifierId: seo.userId });
    expect(d.body.verification.verifiedBy.id).toBe(seo.userId);
    expect(
      (new Date(d.body.verification.expiresAt).getTime() - Date.now()) / 86_400_000,
    ).toBeGreaterThan(180);
    const hidden = await pageId(h, '사고 대응 절차');
    expect(
      (await lim.api('PUT', `/pages/${hidden}/verification`, { verifierId: kang.userId })).status,
    ).toBe(400);
    const del = await park.api('DELETE', `/pages/${pid}/verification`);
    expect(del.body.verification).toBeNull();
    expect((await park.api('DELETE', `/pages/${pid}/verification`)).status).toBe(404);
    expect((await kang.api('GET', `/pages/${pid}`)).body.verification).toBeNull();
    const logs = (
      await h.conn.pool.query(
        `SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
        [pid],
      )
    ).rows.map((x) => x.action);
    expect(logs).toEqual(['page.verified', 'page.verified', 'page.unverified']);
  });

  it('VRF-01 검증 후 블록의 30% 이상이 바뀌면 "검증 후 수정됨" + 이벤트', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    expect((await park.api('PUT', `/pages/${pid}/verification`, {})).status).toBe(200);
    const c = await openDoc(h, choi, pid);
    c.doc.getText('title').insert(c.doc.getText('title').length, ' ');
    await until(
      async () =>
        (
          await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [pid])
        ).rows[0].title.endsWith(' '),
      5000,
      'title',
    );
    expect((await kang.api('GET', `/pages/${pid}`)).body.verification.modifiedAfter).toBe(false); // 제목은 블록이 아니다
    const rt = await connectRt(h, kang);
    const el = c.doc.getXmlFragment('default').get(1) as Y.XmlElement;
    (el.get(0) as Y.XmlText).insert(0, '개정: ');
    await rt.waitFor(
      (f) =>
        f.t === 'ev' &&
        f.type === 'verification.changed' &&
        f.data.verification?.modifiedAfter === true,
      5000,
    );
    rt.close();
    c.destroy();
    expect((await kang.api('GET', `/pages/${pid}`)).body.verification.modifiedAfter).toBe(true);
  });
});

describe('VRF-02·03 검토 알림·현황', () => {
  const deps = () => ({
    db: h.conn.db,
    perms: h.perms,
    publisher: new Publisher(h.conn.db, h.conn),
    logger: createLogger('worker', 'silent'),
  });
  /** 오늘 KST 09:30 */
  const at930 = () => {
    const k = new Date(Date.now() + 9 * 3_600_000);
    return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), 0, 30));
  };

  it('VRF-02 09:00 KST 이후 14일 전 review_due, 당일 review_expired를 한 번씩 검증자에게', async () => {
    const pid = await pageId(h, '불량 유형');
    await park.api('PUT', `/pages/${pid}/verification`, { verifierId: choi.userId });
    const now = at930();
    await h.conn.pool.query(
      `UPDATE page_verifications SET expires_at = $2::timestamptz + interval '10 days' WHERE page_id = $1`,
      [pid, now],
    );
    expect(await reviewReminders(deps(), new Date(now.getTime() - 3_600_000))).toEqual({
      due: 0,
      expired: 0,
    }); // 08:30
    expect(await reviewReminders(deps(), now)).toEqual({ due: 1, expired: 0 });
    expect(await reviewReminders(deps(), now)).toEqual({ due: 0, expired: 0 });
    await runJobs();
    expect((await notes(choi.userId, 'review_due'))[0]).toMatchObject({ page_id: pid });
    await h.conn.pool.query(
      `UPDATE page_verifications SET expires_at = $2::timestamptz + interval '3 hours' WHERE page_id = $1`,
      [pid, now],
    );
    expect(await reviewReminders(deps(), now)).toEqual({ due: 0, expired: 1 });
    await runJobs();
    expect((await notes(choi.userId, 'review_expired'))[0].data.expiresAt).toBeTruthy();
  });

  it('VRF-02 검증자가 비활성이면 full 보유자(팀스페이스 소유자)에게', async () => {
    const pid = await pageId(h, '오더 접수');
    const owner = await login(h, 'jung.hyejin');
    await owner.api('PUT', `/pages/${pid}/verification`, { verifierId: kang.userId });
    const now = at930();
    await h.conn.pool.query(
      `UPDATE page_verifications SET expires_at = $2::timestamptz + interval '5 days' WHERE page_id = $1`,
      [pid, now],
    );
    await h.conn.pool.query(
      'UPDATE workspace_members SET deactivated_at = now() WHERE user_id = $1',
      [kang.userId],
    );
    try {
      expect((await reviewReminders(deps(), now)).due).toBe(1);
      await runJobs();
      expect((await notes(owner.userId, 'review_due')).map((n) => n.page_id)).toContain(pid);
      expect((await notes(kang.userId, 'review_due')).map((n) => n.page_id)).not.toContain(pid);
    } finally {
      await h.conn.pool.query(
        'UPDATE workspace_members SET deactivated_at = NULL WHERE user_id = $1',
        [kang.userId],
      );
    }
  });

  it('VRF-03 팀스페이스 검증 현황: 상태별 수와 목록 (볼 수 있는 페이지만)', async () => {
    const r = await kang.api('GET', `/teamspaces/${prodTs}/verifications`);
    expect(r.status).toBe(200);
    expect(
      r.body.counts.expired + r.body.counts.verified + r.body.counts.expiring,
    ).toBeGreaterThanOrEqual(2);
    expect(r.body.counts.unverified).toBeGreaterThan(0);
    const exp = await kang.api('GET', `/teamspaces/${prodTs}/verifications?status=expiring`);
    expect(exp.body.items.every((i: { status: string }) => i.status === 'expiring')).toBe(true);
    const closed = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = 'IT 보안'`))
      .rows[0].id;
    expect((await kang.api('GET', `/teamspaces/${closed}/verifications`)).status).toBe(404);
  });
});

describe('NOTI-01 알림 보관', () => {
  it('NOTI-01 90일 지난 읽은 알림만 cron이 지운다', async () => {
    const old = uuidv7();
    const unread = uuidv7();
    for (const [id, read] of [
      [old, true],
      [unread, false],
    ] as const)
      await h.conn.pool.query(
        `INSERT INTO notifications (id, workspace_id, user_id, type, group_key, read_at, created_at) VALUES ($1, $2, $3, 'shared', $4, $5, now() - interval '100 days')`,
        [id, ws, kang.userId, `t:${id}`, read ? new Date(Date.now() - 91 * 86_400_000) : null],
      );
    const task = m3CronTasks({ ...deps2(), redis: h.conn.redis }).find(
      (t) => t.name === 'notifications-cleanup',
    )!;
    await task.run();
    const left = (
      await h.conn.pool.query('SELECT id FROM notifications WHERE id = ANY($1)', [[old, unread]])
    ).rows.map((r) => r.id);
    expect(left).toEqual([unread]);
  });
});

const deps2 = () => ({
  db: h.conn.db,
  perms: h.perms,
  storage: createStorage(h.config),
  publisher: new Publisher(h.conn.db, h.conn),
  logger: createLogger('worker', 'silent'),
});
