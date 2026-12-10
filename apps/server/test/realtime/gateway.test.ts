import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  clearRateLimits,
  connectRt,
  login,
  ORIGIN,
  pageId,
  sleep,
  startHarness,
  userId,
  type Harness,
  type Session,
} from '../integration/harness.js';

let h: Harness;
let ws: string;
let insider: Session; // IT 보안 멤버
let outsider: Session; // 영업
beforeAll(async () => {
  h = await startHarness({ gateway: { heartbeatMs: 400, catchUpMs: 300 } });
  ws = h.workspaceId;
  insider = await login(h, 'han.yuna');
  outsider = await login(h, 'kang.dongwook');
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const seqNow = async () =>
  Number(
    (
      await h.conn.pool.query('SELECT seq FROM workspace_event_counters WHERE workspace_id = $1', [
        ws,
      ])
    ).rows[0].seq,
  );

const titleEvent = (pid: string, title: string) =>
  h.publisher.run(async (_tx, ev) => {
    ev.emit(
      ws,
      'page.updated',
      { kind: 'pages', pageIds: [pid] },
      { pageId: pid, changes: { title } },
    );
  });

const rejectStatus = (url: string, headers: Record<string, string> = { origin: ORIGIN }) =>
  new Promise<number>((resolve) => {
    const w = new WebSocket(url, { headers });
    w.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    w.on('open', () => {
      resolve(101);
      w.close();
    });
    w.on('error', () => {});
  });

describe('RT-02 연결 · 티켓', () => {
  it('RT-02 티켓은 한 번만 쓸 수 있다 (GETDEL)', async () => {
    const c = await connectRt(h, insider);
    await c.waitFor((f) => f.t === 'ready');
    expect(c.frames[0]).toMatchObject({ t: 'hello', ws });
    expect(await rejectStatus(`${h.gatewayUrl}?ticket=${c.ticket}`)).toBe(401);
    expect(await rejectStatus(`${h.gatewayUrl}?ticket=nope-nope-nope-nope-nope`)).toBe(401);
    c.close();
  });
  it('RT-02 허용되지 않은 Origin은 403, 다른 경로는 404, base path 접두사 경로는 받는다', async () => {
    const t = await insider.api('POST', '/rt/tickets');
    expect(
      await rejectStatus(`${h.gatewayUrl}?ticket=${t.body.ticket}`, {
        origin: 'https://evil.example',
      }),
    ).toBe(403);
    const base = h.gatewayUrl.replace(/\/rt$/, '');
    expect(await rejectStatus(`${base}/other?ticket=${t.body.ticket}`)).toBe(404);
    const t2 = await insider.api('POST', '/rt/tickets');
    expect(await rejectStatus(`${base}/code/ports/5280/rt?ticket=${t2.body.ticket}`)).toBe(101);
  });
});

describe('RT-03 커서 재전송', () => {
  it('RT-03 커서 이후 이벤트를 seq 순서로 다시 보내고 ready 후 실시간으로 이어 받는다', async () => {
    const pid = await pageId(h, '회사 규정');
    const before = await seqNow();
    await titleEvent(pid, 'A');
    await titleEvent(pid, 'B');
    await titleEvent(pid, 'C');
    const c = await connectRt(h, outsider, { cursor: String(before) });
    const ready = await c.waitFor((f) => f.t === 'ready');
    expect(ready.seq).toBe(before + 3);
    expect(c.events().map((e) => e.data.changes.title)).toEqual(['A', 'B', 'C']);
    expect(c.events().map((e) => e.seq)).toEqual([before + 1, before + 2, before + 3]);
    await titleEvent(pid, 'D');
    await c.waitFor((f) => f.t === 'ev' && f.data.changes.title === 'D');
    expect(c.events().map((e) => e.seq)).toEqual([before + 1, before + 2, before + 3, before + 4]);
    c.close();
  });
  it('RT-03 커서 없이 연결하면 재전송 없이 지금부터 받는다', async () => {
    const pid = await pageId(h, '회사 규정');
    await titleEvent(pid, 'old');
    const c = await connectRt(h, outsider);
    await c.waitFor((f) => f.t === 'ready');
    expect(c.events()).toHaveLength(0);
    c.close();
  });
  it('RT-03 PUBLISH가 빠진 이벤트(구멍)는 DB에서 메워 순서대로 보낸다', async () => {
    const pid = await pageId(h, '회사 규정');
    const c = await connectRt(h, outsider);
    await c.waitFor((f) => f.t === 'ready');
    // 커밋은 됐지만 PUBLISH가 사라진 이벤트
    const { rows } = await h.conn.pool.query(
      'UPDATE workspace_event_counters SET seq = seq + 1 WHERE workspace_id = $1 RETURNING seq',
      [ws],
    );
    await h.conn.pool.query(
      `INSERT INTO events (workspace_id, seq, type, page_ids, data) VALUES ($1, $2, 'page.updated', ARRAY[$3]::uuid[], $4)`,
      [ws, rows[0].seq, pid, { pageId: pid, changes: { title: 'lost' } }],
    );
    await titleEvent(pid, 'after');
    await c.waitFor((f) => f.t === 'ev' && f.data.changes.title === 'after');
    expect(c.events().map((e) => e.data.changes.title)).toEqual(['lost', 'after']);
    c.close();
  });
  it('RT-03 마지막 PUBLISH가 사라져도 주기 확인으로 받는다', async () => {
    const pid = await pageId(h, '회사 규정');
    const c = await connectRt(h, outsider);
    await c.waitFor((f) => f.t === 'ready');
    const { rows } = await h.conn.pool.query(
      'UPDATE workspace_event_counters SET seq = seq + 1 WHERE workspace_id = $1 RETURNING seq',
      [ws],
    );
    await h.conn.pool.query(
      `INSERT INTO events (workspace_id, seq, type, page_ids, data) VALUES ($1, $2, 'page.updated', ARRAY[$3]::uuid[], $4)`,
      [ws, rows[0].seq, pid, { pageId: pid, changes: { title: 'tail' } }],
    );
    await c.waitFor((f) => f.t === 'ev' && f.data.changes.title === 'tail', 3_000);
    c.close();
  });
  it('RT-03 커서가 서버보다 앞서거나, 보관 기간이 지나 앞부분이 없으면 resync_required', async () => {
    const now = await seqNow();
    const a = await connectRt(h, outsider, { cursor: String(now + 100) });
    expect((await a.waitFor((f) => f.t === 'resync_required')).seq).toBe(now);
    a.close();
    await h.conn.pool.query('DELETE FROM events WHERE workspace_id = $1 AND seq = 1', [ws]);
    const b = await connectRt(h, outsider, { cursor: '0' });
    await b.waitFor((f) => f.t === 'resync_required');
    b.close();
  });
  it('RT-03 1만 건을 넘는 간격은 resync_required', async () => {
    await h.conn.pool.query(
      'UPDATE workspace_event_counters SET seq = seq + 10001 WHERE workspace_id = $1',
      [ws],
    );
    const now = await seqNow();
    const c = await connectRt(h, outsider, { cursor: String(now - 10_001) });
    await c.waitFor((f) => f.t === 'resync_required');
    c.close();
  });
});

describe('RT-04 받는 사람 권한 필터', () => {
  it('RT-04 볼 수 없는 페이지의 이벤트(제목 변경 포함)는 받지 않는다', async () => {
    const secret = await pageId(h, '보안 정책');
    const open = await pageId(h, '회사 규정');
    const a = await connectRt(h, insider);
    const b = await connectRt(h, outsider);
    await Promise.all([a.waitFor((f) => f.t === 'ready'), b.waitFor((f) => f.t === 'ready')]);
    await titleEvent(secret, '비밀 제목');
    await titleEvent(open, '공개 제목');
    await a.waitFor((f) => f.t === 'ev' && f.data.changes.title === '공개 제목');
    await b.waitFor((f) => f.t === 'ev' && f.data.changes.title === '공개 제목');
    expect(a.events().map((e) => e.data.changes.title)).toEqual(['비밀 제목', '공개 제목']);
    expect(JSON.stringify(b.frames)).not.toContain('비밀 제목');
    a.close();
    b.close();
  });
  it('RT-04 본인 전용(users)·페이지 구독자(subscribers) 이벤트', async () => {
    const pid = await pageId(h, '회사 규정');
    const a = await connectRt(h, insider);
    const b = await connectRt(h, outsider);
    await Promise.all([a.waitFor((f) => f.t === 'ready'), b.waitFor((f) => f.t === 'ready')]);
    b.send({ t: 'sub', pages: [pid] });
    await sleep(100);
    const me = await userId(h, 'kang.dongwook');
    await h.publisher.run(async (_tx, ev) => {
      ev.emit(ws, 'notification.read', { kind: 'users', userIds: [me] }, { ids: [] });
      ev.emit(
        ws,
        'page.content_saved',
        { kind: 'subscribers', pageIds: [pid] },
        { pageId: pid, docVersion: 2, updatedBy: null },
      );
      ev.emit(
        ws,
        'page.updated',
        { kind: 'pages', pageIds: [pid] },
        { pageId: pid, changes: { title: 'end' } },
      );
    });
    await a.waitFor((f) => f.t === 'ev' && f.type === 'page.updated');
    await b.waitFor((f) => f.t === 'ev' && f.type === 'page.updated');
    expect(b.events().map((e) => e.type)).toEqual([
      'notification.read',
      'page.content_saved',
      'page.updated',
    ]);
    expect(a.events().map((e) => e.type)).toEqual(['page.updated']);
    a.close();
    b.close();
  });
  it('RT-04 비공개 팀스페이스 이벤트는 멤버만', async () => {
    const tsId = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = 'IT 보안'`))
      .rows[0].id;
    const a = await connectRt(h, insider);
    const b = await connectRt(h, outsider);
    await Promise.all([a.waitFor((f) => f.t === 'ready'), b.waitFor((f) => f.t === 'ready')]);
    await h.publisher.run(async (_tx, ev) => {
      ev.emit(
        ws,
        'teamspace.updated',
        { kind: 'teamspace', teamspaceId: tsId },
        {
          teamspaceId: tsId,
          teamspace: {
            id: tsId,
            name: 'IT 보안',
            icon: null,
            visibility: 'closed',
            archivedAt: null,
          },
        },
      );
    });
    const pid = await pageId(h, '회사 규정');
    await titleEvent(pid, 'marker');
    await b.waitFor((f) => f.t === 'ev' && f.data.changes?.title === 'marker');
    await a.waitFor((f) => f.t === 'ev' && f.data.changes?.title === 'marker');
    expect(a.events().some((e) => e.type === 'teamspace.updated')).toBe(true);
    expect(b.events().some((e) => e.type === 'teamspace.updated')).toBe(false);
    a.close();
    b.close();
  });
  it('RT-01 등록되지 않은 이벤트·받는 사람이 다른 이벤트는 발행 단계에서 거부된다', async () => {
    await expect(
      h.publisher.run(async (_tx, ev) =>
        ev.emit(ws, 'nope.event' as never, { kind: 'pages', pageIds: [] }, {} as never),
      ),
    ).rejects.toThrow();
    await expect(
      h.publisher.run(async (_tx, ev) =>
        ev.emit(ws, 'page.updated', { kind: 'users', userIds: [] }, { pageId: ws, changes: {} }),
      ),
    ).rejects.toThrow();
  });
});

describe('RT-06 heartbeat', () => {
  it('RT-06 ping에 답하지 않으면 2회 뒤 끊고(4002), 답하면 유지한다', async () => {
    const dead = await connectRt(h, outsider, {}, { autoPong: false });
    const alive = await connectRt(h, outsider);
    const code = await dead.closed;
    expect(code).toBe(4002);
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
    expect(alive.frames.filter((f) => f.t === 'ping').length).toBeGreaterThanOrEqual(2);
    alive.close();
  });
});

describe('M1 보안 검토 (Gateway)', () => {
  it('확인 필요 3 비활성 사용자는 본인 전용·팀스페이스 이벤트도 받지 않는다', async () => {
    const c = await connectRt(h, outsider);
    await c.waitFor((f) => f.t === 'ready');
    await h.conn.pool.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [
      outsider.userId,
    ]);
    await h.publisher.run(async (_tx, ev) => {
      ev.emit(ws, 'notification.read', { kind: 'users', userIds: [outsider.userId] }, { ids: [] });
    });
    await sleep(400);
    expect(c.events().some((e) => e.type === 'notification.read')).toBe(false);
    await h.conn.pool.query('UPDATE users SET deactivated_at = NULL WHERE id = $1', [
      outsider.userId,
    ]);
    c.close();
  });
  it('L5 휘발성 db.cell_focus는 보내는 사람도 그 DB를 볼 수 있어야 중계된다', async () => {
    const db = await pageId(h, '업무 트래커');
    const kwon = await login(h, 'kwon.nari');
    const a = await connectRt(h, insider);
    const b = await connectRt(h, kwon);
    const out = await connectRt(h, outsider);
    await Promise.all([a, b, out].map((x) => x.waitFor((f) => f.t === 'ready')));
    for (const x of [a, b, out]) x.send({ t: 'sub', pages: [db] });
    await sleep(100);
    out.send({ t: 'eph', type: 'db.cell_focus', data: { dbId: db, rowId: 'r', propertyId: 'p' } });
    await sleep(300);
    expect(a.frames.some((f) => f.t === 'eph')).toBe(false);
    b.send({ t: 'eph', type: 'db.cell_focus', data: { dbId: db, rowId: 'r', propertyId: 'p' } });
    const got = await a.waitFor((f) => f.t === 'eph');
    expect(got.data).toMatchObject({ dbId: db, userId: kwon.userId });
    expect(out.frames.some((f) => f.t === 'eph')).toBe(false);
    for (const x of [a, b, out]) x.close();
  });
});
