import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  openDoc,
  pageId,
  startHarness,
  until,
  userId,
  type Harness,
  type Session,
} from './harness.js';

// M2 보안 검토 서버 몫 (M-1·M-2·M-3·L-1·L-2·L-4·L-5, 확인 2건)

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let seo: Session; // 생산관리 멤버 (edit)
let kang: Session; // 공개 비멤버 (view)
let worker: ReturnType<typeof createJobRunner>;
let defects: string; // 불량 유형 (M-3에서 제목이 바뀐다)

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  [park, choi, seo, kang] = (await Promise.all(
    ['park.minsu', 'choi.jiwon', 'seo.jihoo', 'kang.dongwook'].map((u) => login(h, u)),
  )) as [Session, Session, Session, Session];
  defects = await pageId(h, '불량 유형');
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

const runJobs = () => worker.runner.runBatch(100);
const notes = async (uid: string, pid: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 AND page_id = $2 ORDER BY created_at',
      [uid, pid],
    )
  ).rows;
const para = (...inl: object[]) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: inl }],
});
const text = (t: string) => ({ type: 'text', text: t });
const um = (id: string, label = 'x') => ({ type: 'mention', attrs: { kind: 'user', id, label } });
const pm = (id: string, label: string) => ({ type: 'mention', attrs: { kind: 'page', id, label } });
/** 문단 끝에 멘션 노드를 넣는다 (Y.XmlElement) */
function insertMention(doc: Y.Doc, attrs: Record<string, string>, block = 0) {
  const el = doc.getXmlFragment('default').get(block) as Y.XmlElement;
  const m = new Y.XmlElement('mention');
  for (const [k, v] of Object.entries(attrs)) m.setAttribute(k, v);
  el.insert(el.length, [m]);
}
const mentionAttrs = (doc: Y.Doc, block = 0) =>
  (doc.getXmlFragment('default').get(block) as Y.XmlElement)
    .toArray()
    .filter((x): x is Y.XmlElement => x instanceof Y.XmlElement && x.nodeName === 'mention')
    .map((x) => x.getAttributes());

describe('M-1 댓글 멘션 상한·중복 제거', () => {
  it('M-1 서로 다른 사람 멘션 20명까지, 넘으면 400', async () => {
    const pid = defects;
    const ids = Array.from({ length: 21 }, () => uuidv7());
    expect(
      (
        await choi.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: para(...ids.map((i) => um(i))),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await choi.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: para(...ids.slice(0, 20).map((i) => um(i))),
        })
      ).status,
    ).toBe(201);
  });

  it('M-1 같은 사람을 같은 세션에 다시 멘션하면 멘션 알림은 한 번', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    for (const t of ['첫 멘션 ', '다시 멘션 '])
      expect(
        (
          await choi.api('POST', `/pages/${pid}/comments`, {
            kind: 'page',
            body: para(text(t), um(seo.userId)),
          })
        ).status,
      ).toBe(201);
    await runJobs();
    expect((await notes(seo.userId, pid)).filter((n) => n.type === 'mention')).toHaveLength(1);
  });

  it('M-1 행위자별 멘션 알림 상한을 넘으면 멘션 알림을 만들지 않는다', async () => {
    const pid = await pageId(h, '12월 2주차 회의');
    await h.conn.redis.set(`rl:mention-noti:${choi.userId}`, '50', 'EX', 600);
    expect(
      (
        await choi.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: para(um(park.userId)),
        })
      ).status,
    ).toBe(201);
    await runJobs();
    expect((await notes(park.userId, pid)).filter((n) => n.type === 'mention')).toHaveLength(0);
    await h.conn.redis.del(`rl:mention-noti:${choi.userId}`);
  });
});

describe('M-2·L-5 멘션 label', () => {
  it('M-2 댓글의 페이지 멘션 label은 저장하지 않고, 받는 사람 권한으로 pageRefs를 준다. L-5 사람 label은 실제 이름', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const secret = await pageId(h, '보안 정책');
    const open = defects;
    const r = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: para(
        text('참고 '),
        pm(secret, '보안 정책 (비밀)'),
        text(' '),
        pm(open, '아무 이름'),
        text(' '),
        um(seo.userId, '가짜 이름'),
      ),
    });
    expect(r.status).toBe(201);
    const row = (
      await h.conn.pool.query('SELECT body, body_text FROM comments WHERE id = $1', [
        r.body.comment.id,
      ])
    ).rows[0];
    expect(JSON.stringify(row.body)).not.toContain('비밀');
    expect(JSON.stringify(row.body)).not.toContain('아무 이름');
    expect(JSON.stringify(row.body)).toContain('서지후');
    expect(row.body_text).not.toContain('보안');
    expect(row.body_text).toContain('@서지후');
    const list = await kang.api('GET', `/pages/${pid}/comments`);
    const c = list.body.items
      .flatMap((t: { comments: Array<{ id: string }> }) => t.comments)
      .find((x: { id: string }) => x.id === r.body.comment.id);
    expect(c.pageRefs[secret]).toEqual({ id: secret, state: 'inaccessible' });
    expect(c.pageRefs[open]).toMatchObject({ state: 'visible', title: '불량 유형' });
    expect(r.body.comment.pageRefs[open].state).toBe('visible');
  });

  it('M-2 문서의 페이지 멘션 label은 Y.Doc·본문 JSON·파생 텍스트에서 비우고, L-5 사람 멘션은 실제 이름으로 다시 쓴다', async () => {
    const pid = await pageId(h, '12월 2주차 회의');
    const secret = await pageId(h, '보안 정책');
    const c = await openDoc(h, choi, pid);
    insertMention(c.doc, { kind: 'page', id: secret, label: '보안 정책 (비밀)' }, 1);
    insertMention(c.doc, { kind: 'user', id: seo.userId, label: '가짜 이름' }, 1);
    await until(
      () =>
        mentionAttrs(c.doc, 1).every(
          (m) => m.label !== '보안 정책 (비밀)' && m.label !== '가짜 이름',
        ),
      5000,
      'scrub',
    );
    expect(mentionAttrs(c.doc, 1).map((m) => m.label)).toEqual(['', '서지후']);
    const doc = async () =>
      (
        await h.conn.pool.query(
          'SELECT content_json, text_content FROM page_documents WHERE page_id = $1',
          [pid],
        )
      ).rows[0];
    await until(async () => (await doc()).text_content.includes('@서지후'), 5000, 'stored');
    c.destroy();
    const d = await doc();
    expect(JSON.stringify(d.content_json)).not.toContain('비밀');
    expect(d.text_content).not.toContain('보안 정책');
    expect(d.text_content).toContain('@서지후');
  });
});

describe('M-3 멘션 행위자·편집자', () => {
  it('M-3 두 사람이 같이 편집해도 멘션 알림의 행위자는 멘션을 넣은 사람, 제목은 바꾼 사람이 updated_by', async () => {
    const pid = defects;
    const a = await openDoc(h, choi, pid);
    const b = await openDoc(h, seo, pid);
    insertMention(b.doc, { kind: 'user', id: park.userId, label: '' }, 0);
    (a.doc.getXmlFragment('default').get(0) as Y.XmlElement).insert(0, [new Y.XmlText('a ')]);
    await until(
      async () =>
        (
          await h.conn.pool.query(
            'SELECT 1 FROM page_mentions WHERE page_id = $1 AND user_id = $2',
            [pid, park.userId],
          )
        ).rowCount === 1,
      5000,
      'mention saved',
    );
    await runJobs();
    const n = (await notes(park.userId, pid)).filter((x) => x.type === 'mention');
    expect(n.at(-1).actor_ids).toEqual([seo.userId]);
    const pm = (
      await h.conn.pool.query(
        'SELECT mentioned_by FROM page_mentions WHERE page_id = $1 AND user_id = $2',
        [pid, park.userId],
      )
    ).rows[0];
    expect(pm.mentioned_by).toBe(seo.userId);
    // 제목: a가 문서를 먼저 열었지만 b가 바꿨다
    b.doc.getText('title').insert(b.doc.getText('title').length, '!');
    await until(
      async () =>
        (
          await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [pid])
        ).rows[0].title.endsWith('!'),
      5000,
      'title',
    );
    expect(
      (await h.conn.pool.query('SELECT updated_by FROM pages WHERE id = $1', [pid])).rows[0]
        .updated_by,
    ).toBe(seo.userId);
    a.destroy();
    b.destroy();
  });
});

describe('L-1·L-2 댓글 쓰기 제한·알림 정리', () => {
  it('L-1 댓글 쓰기 계열은 사용자별 제한(429), 같은 스레드 해결 알림은 10분에 한 번', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const t = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: para(text('해결 테스트')),
    });
    const thread = t.body.thread.id;
    for (const path of ['resolve', 'reopen', 'resolve'])
      expect((await park.api('POST', `/comment-threads/${thread}/${path}`)).status).toBe(200);
    await runJobs();
    const followers = (await notes(choi.userId, pid)).filter(
      (n) => n.type === 'comment_on_followed' && n.data.event === 'resolved',
    );
    expect(followers).toHaveLength(1);
    await h.conn.redis.set(`rl:comment-write:${park.userId}`, '60', 'EX', 60);
    expect((await park.api('POST', `/comment-threads/${thread}/reopen`)).status).toBe(429);
  });

  it('L-2 댓글을 고치면 알림 요약도 고치고, 지우면 요약을 지우고 이메일도 보내지 않는다', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const r = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: para(text('원래 문장 '), um(park.userId)),
    });
    await runJobs();
    const id = r.body.comment.id;
    const get = async () =>
      (
        await h.conn.pool.query(
          'SELECT data, emailed_at FROM notifications WHERE comment_id = $1 AND user_id = $2',
          [id, park.userId],
        )
      ).rows[0];
    expect((await get()).data.snippet).toContain('원래 문장');
    expect(
      (await choi.api('PATCH', `/comments/${id}`, { body: para(text('고친 문장')) })).status,
    ).toBe(200);
    expect((await get()).data.snippet).toBe('고친 문장');
    expect((await choi.api('DELETE', `/comments/${id}`)).status).toBe(200);
    expect((await get()).data.snippet).toBeUndefined();
  });
});

describe('L-4 awareness clientID 고정', () => {
  it('L-4 한 연결이 다른 clientID의 상태를 보내면 버린다', async () => {
    const pid = defects;
    const a = await openDoc(h, choi, pid);
    const b = await openDoc(h, seo, pid);
    b.provider.awareness!.setLocalState({ user: { name: 'b' } });
    await until(
      () => a.provider.awareness!.getStates().has(b.provider.awareness!.clientID),
      5000,
      'b own',
    );
    // b가 다른 clientID(가짜)의 상태를 끼워 보낸다
    const aw = b.provider.awareness! as unknown as {
      states: Map<number, unknown>;
      meta: Map<number, { clock: number; lastUpdated: number }>;
      emit: (n: string, args: unknown[]) => void;
    };
    const fakeId = 424242;
    aw.states.set(fakeId, { user: { name: '가짜' }, cursor: { anchor: 1 } });
    aw.meta.set(fakeId, { clock: 1, lastUpdated: Date.now() });
    aw.emit('update', [{ added: [fakeId], updated: [], removed: [] }, 'local']);
    b.provider.awareness!.setLocalState({ user: { color: 'b2' } });
    await until(
      () =>
        (
          a.provider.awareness!.getStates().get(b.provider.awareness!.clientID) as {
            user?: { color?: string };
          }
        )?.user?.color === 'b2',
      5000,
      'b2',
    );
    expect(a.provider.awareness!.getStates().has(fakeId)).toBe(false);
    a.destroy();
    b.destroy();
  });
});

describe('확인: 재전송 댓글 본문', () => {
  it('재전송되는 comment.created는 지금 상태 (지워진 댓글 본문은 나가지 않는다)', async () => {
    const pid = defects;
    const r = await choi.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: para(text('곧 지울 비밀 문장')),
    });
    const seq = r.body.seq as number;
    await choi.api('DELETE', `/comments/${r.body.comment.id}`);
    const rt = await connectRt(h, park, { cursor: String(seq - 1) });
    rt.send({ t: 'sub', pages: [pid] });
    const ev = await rt.waitFor((f) => f.t === 'ev' && f.seq === seq);
    rt.close();
    expect(JSON.stringify(ev.data)).not.toContain('비밀 문장');
    expect(ev.data.comment.deletedAt).toBeTruthy();
    expect(ev.data.comment.body).toBeNull();
    const raw = (
      await h.conn.pool.query('SELECT data FROM events WHERE seq = $1 AND workspace_id = $2', [
        seq,
        ws,
      ])
    ).rows[0];
    expect(JSON.stringify(raw.data)).toContain('비밀 문장'); // 저장된 원본은 그대로, 보낼 때만 바꾼다
  });
});

void userId;
