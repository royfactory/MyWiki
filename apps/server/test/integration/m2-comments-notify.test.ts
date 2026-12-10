import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import { createMailProvider } from '@libro/providers';
import { createLogger } from '../../src/common/infra/logger.js';
import { sendEmailDigests } from '../../src/jobs/email.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  ORIGIN,
  pageId,
  PROXIED,
  sleep,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
const PROXIED_URL = `${ORIGIN}${PROXIED}`;
let ws: string;
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let seo: Session; // 생산관리 멤버 (edit)
let kang: Session; // 생산관리 공개 비멤버 (view)
let han: Session; // IT (생산관리 view)
let worker: ReturnType<typeof createJobRunner>;

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  const s = await Promise.all(
    ['park.minsu', 'choi.jiwon', 'seo.jihoo', 'kang.dongwook', 'han.yuna'].map((u) => login(h, u)),
  );
  [park, choi, seo, kang, han] = s as [Session, Session, Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

const doc = (text: string, extra: object[] = []) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }, ...extra] }],
});
const runJobs = () => worker.runner.runBatch(100);
const notifications = async (uid: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY updated_at DESC',
      [uid],
    )
  ).rows;
const grant = async (page: string, user: string, role: string) => {
  await h.conn.pool.query(
    `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, $5)`,
    [uuidv7(), ws, page, user, role],
  );
  await h.perms.changed(ws, { pageIds: [page] });
};
/** 실제 문서에서 만든 Y.RelativePosition (base64) */
async function anchorFor(pid: string) {
  const { rows } = await h.conn.pool.query(
    'SELECT ydoc_state, content_json FROM page_documents WHERE page_id = $1',
    [pid],
  );
  const d = new Y.Doc();
  Y.applyUpdate(d, new Uint8Array(rows[0].ydoc_state));
  const el = d.getXmlFragment('default').get(0) as Y.XmlElement;
  const text = el.get(0) as Y.XmlText;
  const enc = (i: number) =>
    Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, i))).toString(
      'base64',
    );
  return {
    blockId: rows[0].content_json.content[0].attrs.blockId as string,
    start: enc(0),
    end: enc(2),
    quote: text.toString().slice(0, 2),
  };
}
async function command(pid: string, body: unknown) {
  const port = (h.collab.internalServer.address() as AddressInfo).port;
  const r = await fetch(`http://127.0.0.1:${port}/internal/docs/${pid}/commands`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (r.status !== 200) throw new Error(`command ${r.status}`);
}

describe('CMT-01·02 스레드', () => {
  it('CMT-01 인라인 댓글은 Yjs 상대 위치 anchor로 저장되고, 잘못된 위치는 400', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    const anchor = await anchorFor(pid);
    const r = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'inline',
      anchor,
      body: doc('여기 확인'),
    });
    expect(r.status).toBe(201);
    expect(r.body.thread).toMatchObject({ kind: 'inline', anchor, resolvedAt: null });
    expect(r.body.comment).toMatchObject({ bodyText: '여기 확인', author: { name: '최지원' } });
    const bad = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'inline',
      anchor: { ...anchor, start: 'AAAA' },
      body: doc('x'),
    });
    expect(bad.status).toBe(400);
    expect(
      (
        await choi.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: { type: 'doc', content: [{ type: 'paragraph' }] },
        })
      ).status,
    ).toBe(400);
  });
  it('CMT-01 comment 이상만 쓴다 (보기 403), comment 권한자는 쓸 수 있고 잠긴 페이지에도 쓴다', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    expect(
      (await kang.api('POST', `/pages/${pid}/comments`, { kind: 'page', body: doc('x') })).status,
    ).toBe(403);
    await grant(pid, kang.userId, 'comment');
    expect(
      (
        await kang.api('POST', `/pages/${pid}/comments`, {
          kind: 'block',
          blockId: 'B1',
          body: doc('블록 댓글'),
        })
      ).status,
    ).toBe(201);
    await h.conn.pool.query('UPDATE pages SET locked_at = now() WHERE id = $1', [pid]);
    expect(
      (
        await choi.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: doc('잠금 중 댓글'),
        })
      ).status,
    ).toBe(201);
    await h.conn.pool.query('UPDATE pages SET locked_at = NULL WHERE id = $1', [pid]);
  });
  it('CMT-03 답글, 새 댓글은 페이지 구독자에게 실시간(comment.created), 구독하지 않은 연결은 받지 않는다', async () => {
    const pid = await pageId(h, '12월 2주차 회의');
    const sub = await connectRt(h, park);
    const other = await connectRt(h, park);
    await Promise.all([sub.waitFor((f) => f.t === 'ready'), other.waitFor((f) => f.t === 'ready')]);
    sub.send({ t: 'sub', pages: [pid] });
    await sleep(100);
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('첫 댓글'),
    });
    const reply = await seo.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('답글'),
    });
    expect(reply.body.thread.comments.map((c: any) => c.bodyText)).toEqual(['첫 댓글', '답글']);
    const ev = await sub.waitFor(
      (f) => f.t === 'ev' && f.type === 'comment.created' && f.data.comment.bodyText === '답글',
    );
    expect(ev.data).toMatchObject({ pageId: pid, threadId: t.body.thread.id });
    expect(other.events().some((e) => e.type === 'comment.created')).toBe(false);
    // 다른 페이지의 스레드에는 답글을 달 수 없다
    expect(
      (
        await choi.api('POST', `/pages/${await pageId(h, '불량 유형')}/comments`, {
          threadId: t.body.thread.id,
          body: doc('x'),
        })
      ).status,
    ).toBe(404);
    sub.close();
    other.close();
  });
});

describe('CMT-03 편집·삭제·해결', () => {
  it('CMT-03 자기 댓글만 편집(편집됨), 삭제는 자기 것 또는 full, 삭제된 댓글은 자리만 남는다', async () => {
    const pid = await pageId(h, '주간 회의록');
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('원래 내용'),
    });
    const cid = t.body.comment.id;
    const e = await choi.api('PATCH', `/comments/${cid}`, {
      body: doc('고친 내용', [
        {
          type: 'text',
          text: ' 링크',
          marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
        },
      ]),
    });
    expect(e.status).toBe(200);
    expect(e.body.comment.editedAt).not.toBeNull();
    expect(JSON.stringify(e.body.comment.body)).not.toContain('javascript');
    expect((await seo.api('PATCH', `/comments/${cid}`, { body: doc('남의 것') })).status).toBe(403);
    expect((await seo.api('DELETE', `/comments/${cid}`)).status).toBe(403);
    const reply = await seo.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('답'),
    });
    const del = await park.api('DELETE', `/comments/${cid}`);
    expect(del.status).toBe(200);
    expect(del.body.comment).toMatchObject({ body: null, bodyText: '' });
    expect(del.body.comment.deletedAt).not.toBeNull();
    const list = await choi.api('GET', `/pages/${pid}/comments`);
    const thread = list.body.items.find((x: any) => x.id === t.body.thread.id);
    expect(thread.comments.map((c: any) => c.bodyText)).toEqual(['', '답']);
    expect((await seo.api('DELETE', `/comments/${reply.body.comment.id}`)).status).toBe(200);
    expect((await kang.api('PATCH', `/comments/${uuidv7()}`, { body: doc('x') })).status).toBe(404);
  });
  it('CMT-03 해결하면 해결된 목록으로, 다시 열 수 있다 (thread.resolved), 보기 권한자는 403', async () => {
    const pid = await pageId(h, '주간 회의록');
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('해결할 것'),
    });
    expect((await kang.api('POST', `/comment-threads/${t.body.thread.id}/resolve`)).status).toBe(
      403,
    );
    const r = await seo.api('POST', `/comment-threads/${t.body.thread.id}/resolve`);
    expect(r.body.thread.resolvedBy.name).toBe('서지후');
    const open = (await choi.api('GET', `/pages/${pid}/comments?status=open`)).body.items.map(
      (x: any) => x.id,
    );
    const resolved = (
      await choi.api('GET', `/pages/${pid}/comments?status=resolved`)
    ).body.items.map((x: any) => x.id);
    expect(open).not.toContain(t.body.thread.id);
    expect(resolved).toContain(t.body.thread.id);
    expect(
      (
        await h.conn.pool.query(
          `SELECT 1 FROM events WHERE type = 'thread.resolved' AND $1 = ANY(page_ids)`,
          [pid],
        )
      ).rowCount,
    ).toBeGreaterThan(0);
    expect(
      (await seo.api('POST', `/comment-threads/${t.body.thread.id}/reopen`)).body.thread.resolvedAt,
    ).toBeNull();
    const s = (
      await h.conn.pool.query('SELECT comment_text FROM search_docs WHERE page_id = $1', [pid])
    ).rows[0];
    expect(s.comment_text).toContain('해결할 것');
  });
});

describe('NOTI-01·02 알림·팔로우', () => {
  it('NOTI-02 댓글을 달면 자동 팔로우, 해제(muted)하면 다시 자동 팔로우되지 않는다', async () => {
    const pid = await pageId(h, '불량 유형');
    await han
      .api('POST', `/pages/${pid}/comments`, { kind: 'page', body: doc('x') })
      .catch(() => {});
    await grant(pid, han.userId, 'comment');
    await han.api('POST', `/pages/${pid}/comments`, { kind: 'page', body: doc('팔로우 확인') });
    expect((await han.api('GET', `/pages/${pid}`)).body.following).toBe(true);
    expect((await han.api('DELETE', `/pages/${pid}/follow`)).body).toEqual({ following: false });
    await han.api('POST', `/pages/${pid}/comments`, { kind: 'page', body: doc('또') });
    expect((await han.api('GET', `/pages/${pid}`)).body.following).toBe(false);
    expect((await han.api('PUT', `/pages/${pid}/follow`)).body).toEqual({ following: true });
  });
  it('NOTI-01 답글 → 스레드 참여자 comment_reply, 팔로워 comment_on_followed, 1시간 안은 하나로 묶인다(행위자 수)', async () => {
    const pid = (
      await park.api('POST', '/pages', {
        teamspaceId: (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '생산관리'`))
          .rows[0].id,
        title: '알림 테스트',
      })
    ).body.page.id;
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('질문 있습니다'),
    });
    await runJobs();
    // park은 페이지를 만들어 팔로워 → comment_on_followed
    expect((await notifications(park.userId)).find((n) => n.page_id === pid)).toMatchObject({
      type: 'comment_on_followed',
    });
    await seo.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('답 1'),
    });
    await park.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('답 2'),
    });
    await runJobs();
    const mine = (await notifications(choi.userId)).filter((n) => n.page_id === pid);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ type: 'comment_reply' });
    expect(mine[0].actor_ids).toHaveLength(2);
    const list = await choi.api('GET', '/notifications');
    const n = list.body.items.find((x: any) => x.pageId === pid);
    expect(n).toMatchObject({
      type: 'comment_reply',
      accessible: true,
      actorCount: 2,
      page: { title: '알림 테스트' },
      data: { snippet: '답 2' },
    });
    expect(n.actors.map((x: any) => x.name)).toEqual(['박민수', '서지후']);
    // 자기 댓글에는 자기에게 알림이 없다
    expect(
      (await notifications(park.userId)).filter(
        (x) => x.page_id === pid && x.type === 'comment_reply',
      ),
    ).toEqual([]);
  });
  it('NOTI-01 notification.created는 본인에게 실시간, 읽음·모두 읽음·안 읽은 수, notification.read', async () => {
    const pid = await pageId(h, '주간 회의록');
    const rt = await connectRt(h, choi);
    await rt.waitFor((f) => f.t === 'ready');
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('실시간'),
    });
    await seo.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('실시간 답'),
    });
    await runJobs();
    const ev = await rt.waitFor(
      (f) =>
        f.t === 'ev' && f.type === 'notification.created' && f.data.notification.pageId === pid,
    );
    expect(ev.data.notification.type).toBe('comment_reply');
    const before = (await choi.api('GET', '/notifications/unread-count')).body.count;
    expect(before).toBeGreaterThan(0);
    const r1 = await choi.api('POST', '/notifications/read', { ids: [ev.data.notification.id] });
    expect(r1.body).toMatchObject({ updated: 1, unreadCount: before - 1 });
    await rt.waitFor((f) => f.t === 'ev' && f.type === 'notification.read');
    const all = await choi.api('POST', '/notifications/read', { all: true });
    expect(all.body.unreadCount).toBe(0);
    expect((await choi.api('GET', '/notifications?unread=true')).body.items).toEqual([]);
    expect(
      (await seo.api('POST', '/notifications/read', { ids: [ev.data.notification.id] })).body
        .updated,
    ).toBe(0);
    rt.close();
  });
  it('NOTI-01 권한을 잃은 페이지의 알림은 제목·요약 없이 accessible=false', async () => {
    const pid = await pageId(h, '선적 일정');
    await grant(pid, han.userId, 'comment');
    const t = await han.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: doc('비밀 요약'),
    });
    await kang.api('POST', `/pages/${pid}/comments`, {
      threadId: t.body.thread.id,
      body: doc('답'),
    });
    await runJobs();
    await h.conn.pool.query('DELETE FROM page_grants WHERE page_id = $1 AND subject_id = $2', [
      pid,
      han.userId,
    ]);
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'none' WHERE name = '영업'`);
    await h.perms.changed(ws, { scope: 'workspace' });
    const n = (await han.api('GET', '/notifications')).body.items.find(
      (x: any) => x.pageId === pid,
    );
    expect(n).toMatchObject({ accessible: false, page: null, data: {}, threadId: null });
    expect(JSON.stringify(n)).not.toContain('선적 일정');
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'view' WHERE name = '영업'`);
    await h.perms.changed(ws, { scope: 'workspace' });
  });
});

describe('LINK-01~04 멘션·백링크', () => {
  it('LINK-01 저장 때 새 사람 멘션만 알림, 볼 수 없는 사람은 알림 없음, 같은 세션의 반복 멘션은 한 번', async () => {
    const pid = (
      await park.api('POST', '/pages', {
        teamspaceId: (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '생산관리'`))
          .rows[0].id,
        title: '멘션 문서',
      })
    ).body.page.id;
    const itOnly = (
      await h.conn.pool.query(`SELECT id FROM users WHERE email = 'kwon.nari@sae-a.test'`)
    ).rows[0].id;
    await h.conn.pool.query(
      `UPDATE teamspaces SET nonmember_role = 'none' WHERE name = '생산관리'`,
    ); // kwon(IT)은 못 본다
    await h.perms.changed(ws, { scope: 'workspace' });
    const B = (n: number) => `01JF00000000000000000000${String(n).padStart(2, '0')}`;
    const m = (id: string) => ({ type: 'mention', attrs: { kind: 'user', id, label: 'x' } });
    const content = (blocks: object[][]) => ({
      type: 'doc',
      content: blocks.map((inl, i) => ({
        type: 'paragraph',
        attrs: { blockId: B(i + 1) },
        content: [{ type: 'text', text: `문단${i} ` }, ...inl],
      })),
    });
    await command(pid, {
      type: 'replace_content',
      actorId: park.userId,
      reason: 'template',
      payload: { contentJson: content([[m(choi.userId)], [m(itOnly)]]) },
    });
    await runJobs();
    expect(
      (await notifications(choi.userId)).filter((n) => n.page_id === pid && n.type === 'mention'),
    ).toHaveLength(1);
    expect((await notifications(itOnly)).filter((n) => n.page_id === pid)).toHaveLength(0);
    // 같은 사람을 다른 블록에 또 멘션 + 다시 저장 → 알림은 그대로 하나
    await command(pid, {
      type: 'replace_content',
      actorId: park.userId,
      reason: 'template',
      payload: { contentJson: content([[m(choi.userId)], [m(itOnly)], [m(choi.userId)]]) },
    });
    await runJobs();
    const ns = (await notifications(choi.userId)).filter(
      (n) => n.page_id === pid && n.type === 'mention',
    );
    expect(ns).toHaveLength(1);
    expect(ns[0].actor_ids).toEqual([park.userId]);
    expect(ns[0].data.blockId).toBe(B(1));
    // 멘션된 사람은 자동 팔로우
    expect(
      (
        await h.conn.pool.query(
          'SELECT reason FROM page_followers WHERE page_id = $1 AND user_id = $2',
          [pid, choi.userId],
        )
      ).rows[0].reason,
    ).toBe('mentioned');
    await h.conn.pool.query(
      `UPDATE teamspaces SET nonmember_role = 'view' WHERE name = '생산관리'`,
    );
    await h.perms.changed(ws, { scope: 'workspace' });
  });
  it('LINK-01·03 멘션 제안: 사람(canView), 볼 수 있는 페이지, 날짜', async () => {
    const secret = await pageId(h, '보안 정책');
    const r = await han.api('GET', `/mentions/suggest?q=지&pageId=${secret}`);
    expect(r.status).toBe(200);
    const choiS = r.body.users.find((u: any) => u.name === '최지원');
    expect(choiS.canView).toBe(false);
    const it = await han.api('GET', `/mentions/suggest?q=권나리&pageId=${secret}`);
    expect(it.body.users[0]).toMatchObject({ name: '권나리', canView: true });
    expect(
      (await kang.api('GET', `/mentions/suggest?q=보안`)).body.pages.map((p: any) => p.title),
    ).not.toContain('보안 정책');
    expect(
      (await han.api('GET', `/mentions/suggest?q=보안`)).body.pages.map((p: any) => p.title),
    ).toContain('보안 정책');
    const d = await han.api('GET', '/mentions/suggest?q=2026-12-24');
    expect(d.body.dates).toEqual([{ kind: 'date', date: '2026-12-24' }]);
    expect((await han.api('GET', '/mentions/suggest?q=내일')).body.dates[0].kind).toBe('tomorrow');
    expect((await han.api('GET', '/mentions/suggest?q=2026-02-30')).body.dates).toEqual([]);
  });
  it('LINK-04 백링크: 볼 수 있는 페이지만 목록·개수에, 언급 구절 포함, 링크를 지우면 사라진다', async () => {
    const target = await pageId(h, '근태 규정');
    const open = await pageId(h, '출장 규정');
    const secret = await pageId(h, '사고 대응 절차');
    const linkDoc = (text: string) => ({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000K01' },
          content: [
            { type: 'text', text, marks: [{ type: 'link', attrs: { href: `/p/${target}` } }] },
          ],
        },
      ],
    });
    await command(open, {
      type: 'replace_content',
      actorId: park.userId,
      reason: 'template',
      payload: { contentJson: linkDoc('근태 규정 참고') },
    });
    await command(secret, {
      type: 'replace_content',
      actorId: park.userId,
      reason: 'template',
      payload: { contentJson: linkDoc('비밀 언급') },
    });
    const k = await kang.api('GET', `/pages/${target}/backlinks`);
    expect(k.body.total, JSON.stringify(k.body)).toBe(1);
    expect(k.body.items[0], JSON.stringify(k.body.items[0])).toMatchObject({
      page: { title: '출장 규정' },
      snippets: [{ text: '근태 규정 참고' }],
    });
    expect(k.body.items[0].path.map((p: any) => p.title)).toEqual(['회사 규정']);
    expect(JSON.stringify(k.body)).not.toContain('비밀 언급');
    expect((await han.api('GET', `/pages/${target}/backlinks`)).body.total).toBe(2);
    await command(open, {
      type: 'replace_content',
      actorId: park.userId,
      reason: 'template',
      payload: { contentJson: { type: 'doc', content: [{ type: 'paragraph' }] } },
    });
    expect((await kang.api('GET', `/pages/${target}/backlinks`)).body.total).toBe(0);
  });
});

describe('NOTI-03 이메일 (Mailpit)', () => {
  let mailpit: StartedTestContainer;
  beforeAll(async () => {
    mailpit = await new GenericContainer('axllent/mailpit:v1.34.1')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
  }, 120_000);
  afterAll(async () => mailpit?.stop());
  const api = () => `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}/api/v1`;
  const messages = async () =>
    (
      (await (await fetch(`${api()}/messages`)).json()) as {
        messages: Array<{ ID: string; To: Array<{ Address: string }>; Subject: string }>;
      }
    ).messages;
  const bodyOf = async (id: string) =>
    ((await (await fetch(`${api()}/message/${id}`)).json()) as { Text: string }).Text;

  it('NOTI-03 10분 동안 안 읽은 알림을 한 통으로 묶어 보내고(허용 도메인), 30분 안에는 다시 보내지 않으며, 발송 직전 권한을 다시 본다', async () => {
    const mail = createMailProvider({
      driver: 'smtp',
      smtpUrl: `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`,
      from: '세아리브로 <no-reply@sae-a.test>',
      allowedDomains: ['sae-a.test'],
    });
    const deps = {
      db: h.conn.db,
      perms: h.perms,
      mail,
      logger: createLogger('worker', 'silent'),
      // QA2 N2: worker와 같은 설정값 (LIBRO_PUBLIC_APP_URL → WEB_ORIGIN + PROXIED_BASE_PATH)
      appUrl: h.config.publicAppUrl,
    };
    const me = seo.userId;
    await h.conn.pool.query('DELETE FROM notifications WHERE user_id = $1', [me]);
    const ins = (type: string, page: string, snippet: string, minsAgo: number) =>
      h.conn.pool.query(
        `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, actor_ids, group_key, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, ARRAY[$6]::uuid[], $7, $8, now() - make_interval(mins => $9), now() - make_interval(mins => $9))`,
        [
          uuidv7(),
          ws,
          me,
          type,
          page,
          park.userId,
          `${type}:${page}:${uuidv7()}`,
          { snippet },
          minsAgo,
        ],
      );
    await ins('mention', await pageId(h, '주간 회의록'), '확인 부탁 http://evil.example', 15);
    await ins('comment_reply', await pageId(h, '불량 유형'), '답글 요약', 12);
    await ins('mention', await pageId(h, '보안 정책'), '볼 수 없는 페이지', 15); // seo는 못 본다
    await ins('mention', await pageId(h, '근태 규정'), '아직 5분', 5);
    expect(await sendEmailDigests(deps)).toBe(1);
    const got = (await messages()).filter((m) => m.To[0]?.Address === 'seo.jihoo@sae-a.test');
    expect(got).toHaveLength(1);
    expect(got[0]!.Subject).toContain('2');
    const text = await bodyOf(got[0]!.ID);
    expect(text).toContain('주간 회의록');
    // QA2 N2 메일 링크에 base path가 붙는다 (화면이 /code/ports/5280/ 아래)
    expect(text).toContain(`${PROXIED_URL}p/`);
    expect(text).not.toMatch(/http:\/\/localhost:5273\/p\//);
    expect(text).not.toContain('http://evil.example');
    expect(text).not.toContain('볼 수 없는 페이지');
    expect(text).not.toContain('보안 정책');
    // 30분 안 → 다시 보내지 않는다
    await ins('mention', await pageId(h, '출장 규정'), '또 멘션', 20);
    expect(await sendEmailDigests(deps)).toBe(0);
    await mail.close();
  });
  it('NOTI-03 설정: 끄기면 보내지 않고, 멘션만이면 답글은 빼며, 허용 도메인 밖이면 보내지 않는다', async () => {
    const mail = createMailProvider({
      driver: 'smtp',
      smtpUrl: `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`,
      from: 'x <no-reply@sae-a.test>',
      allowedDomains: ['sae-a.com'],
    });
    const deps = {
      db: h.conn.db,
      perms: h.perms,
      mail,
      logger: createLogger('worker', 'silent'),
      appUrl: 'https://libro.example/',
    };
    expect(
      (await kang.api('PUT', '/me/notification-settings', { email: 'mentions' })).body,
    ).toEqual({ email: 'mentions' });
    expect((await kang.api('GET', '/me/notification-settings')).body.email).toBe('mentions');
    await h.conn.pool.query(
      `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, group_key, updated_at) VALUES ($1, $2, $3, 'comment_reply', $4, 'g1', now() - interval '20 minutes')`,
      [uuidv7(), ws, kang.userId, await pageId(h, '바이어 목록')],
    );
    expect(await sendEmailDigests(deps)).toBe(0);
    expect(
      (
        await h.conn.pool.query(
          `SELECT emailed_at FROM notifications WHERE user_id = $1 AND group_key = 'g1'`,
          [kang.userId],
        )
      ).rows[0].emailed_at,
    ).not.toBeNull();
    // 멘션은 보내려 하지만 sae-a.test는 허용 도메인(sae-a.com)이 아니다
    await h.conn.pool.query(
      `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, group_key, updated_at) VALUES ($1, $2, $3, 'mention', $4, 'g2', now() - interval '20 minutes')`,
      [uuidv7(), ws, kang.userId, await pageId(h, '바이어 목록')],
    );
    expect(await sendEmailDigests(deps)).toBe(0);
    expect(
      (await messages()).filter((m) => m.To[0]?.Address === 'kang.dongwook@sae-a.test'),
    ).toHaveLength(0);
    expect((await kang.api('PUT', '/me/notification-settings', { email: 'never' })).status).toBe(
      400,
    );
    await mail.close();
  });
});
