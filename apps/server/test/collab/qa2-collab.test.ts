import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { uuidv7 } from 'uuidv7';
import {
  clearRateLimits,
  login,
  pageId,
  sleep,
  startHarness,
  until,
  type Harness,
  type Session,
} from '../integration/harness.js';

// QA 2차 C1(COL-03 권한을 잃은 오프라인 변경 병합)·C2(COL-07·RT-07 권한 제거 후 차단 지연)

let h: Harness;
let ws: string;
let owner: Session; // 생산관리 소유자 park.minsu
let kang: Session; // 영업 (생산관리 비멤버 → 공개 팀스페이스 view)
let itOwner: Session; // IT 보안(비공개) 소유자 lim.junho

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  owner = await login(h, 'park.minsu');
  kang = await login(h, 'kang.dongwook');
  itOwner = await login(h, 'lim.junho');
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const fragText = (doc: Y.Doc) => doc.getXmlFragment('default').toString();
const dbText = async (pid: string) =>
  (
    await h.conn.pool.query<{ text_content: string }>(
      'SELECT text_content FROM page_documents WHERE page_id = $1',
      [pid],
    )
  ).rows[0]!.text_content;
const teamspaceId = async (name: string) =>
  (await h.conn.pool.query<{ id: string }>('SELECT id FROM teamspaces WHERE name = $1', [name]))
    .rows[0]!.id;

function typeInto(doc: Y.Doc, text: string, block = 0) {
  const el = doc.getXmlFragment('default').get(block) as Y.XmlElement;
  let t = el.get(0) as Y.XmlText | undefined;
  if (!t) {
    t = new Y.XmlText();
    el.insert(0, [t]);
  }
  t.insert(t.length, text);
}

/** 재연결마다 새 티켓을 받는 Node provider (웹과 같게 token을 함수로) */
async function openLive(s: Session, pid: string) {
  const { HocuspocusProvider } = await import('@hocuspocus/provider');
  const doc = new Y.Doc();
  const stateless: any[] = [];
  const closes: Array<{ code: number; reason: string }> = [];
  let authFailed: string | null = null;
  const provider = new HocuspocusProvider({
    url: h.collabUrl,
    name: `page:${pid}`,
    document: doc,
    token: async () => {
      const t = await s.api('POST', '/collab/tickets', { pageId: pid });
      if (t.status !== 200) throw new Error(`ticket ${t.status}`);
      return t.body.ticket as string;
    },
    WebSocketPolyfill: WebSocket,
    onStateless: ({ payload }: { payload: string }) => stateless.push(JSON.parse(payload)),
    onAuthenticationFailed: ({ reason }: { reason: string }) => (authFailed = reason),
    onClose: ({ event }: { event: { code: number; reason?: string } }) =>
      closes.push({ code: event.code, reason: event.reason ?? '' }),
  } as any);
  await until(() => provider.isSynced, 5_000, 'sync');
  return {
    provider,
    doc,
    stateless,
    closes,
    get authFailed() {
      return authFailed;
    },
  };
}

describe('QA2 C1 COL-03 권한을 잃은 오프라인 변경', () => {
  it('COL-03 오프라인 중 멤버에서 빠져 보기만 남으면, 재연결 때 쌓인 변경(sync step2·update)을 병합하지 않는다', async () => {
    const tsId = await teamspaceId('생산관리');
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const add = await owner.api('POST', `/teamspaces/${tsId}/members`, {
      members: [{ subjectType: 'user', subjectId: kang.userId, role: 'member' }],
    });
    expect(add.status).toBe(200);
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: false });

    // 오프라인: 연결을 끊고 로컬에서 입력 (update가 provider에 쌓인다)
    c.provider.disconnect();
    await sleep(200);
    typeInto(c.doc, ' 병합되면 안 되는 글');
    c.doc.getText('title').insert(0, '침입 ');

    // 소유자가 멤버에서 뺀다 → 공개 팀스페이스 비멤버 view
    const del = await owner.api('DELETE', `/teamspaces/${tsId}/members/${kang.userId}`);
    expect(del.status).toBe(200);
    const role = await h.perms.can({ userId: kang.userId, workspaceId: ws }, 'page.read', pid);
    expect(role).toMatchObject({ allowed: true, role: 'view' });

    // 다시 온라인
    c.stateless.length = 0;
    await c.provider.connect();
    await until(
      () => c.stateless.some((m) => m.type === 'connected') || c.closes.length > 0,
      5_000,
      'reconnect',
    );
    await sleep(300);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: true });
    await sleep(800); // 디바운스(150ms) 여러 번
    const doc = h.collab.hocuspocus.documents.get(`page:${pid}`);
    if (doc) expect(fragText(doc)).not.toContain('병합되면 안 되는 글');
    expect(await dbText(pid)).not.toContain('병합되면 안 되는 글');
    const title = (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [pid])).rows[0]
      .title;
    expect(title).not.toContain('침입');
    c.provider.destroy();
  });

  it('COL-03 연결된 채 권한이 낮아진 직후 보낸 update·step2도 반영하지 않는다', async () => {
    const tsId = await teamspaceId('생산관리');
    const pid = await pageId(h, '불량 유형');
    await owner.api('POST', `/teamspaces/${tsId}/members`, {
      members: [{ subjectType: 'user', subjectId: kang.userId, role: 'member' }],
    });
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: false });
    await owner.api('DELETE', `/teamspaces/${tsId}/members/${kang.userId}`);
    await until(
      () => c.stateless.some((m) => m.type === 'perm' && m.readOnly === true),
      5_000,
      'perm',
    );
    typeInto(c.doc, ' 강등 후 입력');
    await sleep(800);
    expect(await dbText(pid)).not.toContain('강등 후 입력');
    c.provider.destroy();
  });
});

describe('QA2 C1 쓰기 직전 재판정', () => {
  it('COL-03 판정 뒤 권한 신호가 왔는데 그 연결이 재평가 대상에서 빠졌어도, 다음 쓰기 전에 다시 판정해 버린다 (4409)', async () => {
    const tsId = await teamspaceId('생산관리');
    const pid = await pageId(h, '12월 1주차 회의');
    const other = await pageId(h, '바이어 목록');
    await owner.api('POST', `/teamspaces/${tsId}/members`, {
      members: [{ subjectType: 'user', subjectId: kang.userId, role: 'member' }],
    });
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: false });
    // 멤버십을 DB에서 지우고, 다른 페이지 범위의 신호만 보낸다 (이 연결은 재평가되지 않는다 = 등록 전 경합 흉내)
    await h.conn.pool.query(
      `DELETE FROM teamspace_members WHERE teamspace_id = $1 AND subject_type = 'user' AND subject_id = $2`,
      [tsId, kang.userId],
    );
    await h.perms.changed(ws, { pageIds: [other] });
    await sleep(300);
    expect(c.stateless.some((m) => m.type === 'perm')).toBe(false);
    typeInto(c.doc, ' 경합 중 입력');
    await until(() => c.closes.some((e) => e.code === 4409), 5_000, 'read-only close');
    expect(c.stateless.some((m) => m.type === 'perm' && m.readOnly === true)).toBe(true);
    await sleep(500);
    expect(await dbText(pid)).not.toContain('경합 중 입력');
    const doc = h.collab.hocuspocus.documents.get(`page:${pid}`);
    if (doc) expect(fragText(doc)).not.toContain('경합 중 입력');
    c.provider.destroy();
  });
});

/** 볼 수 없게 되면 5초 안에 forbidden 상태 메시지 + 소켓 4403 종료, 다시 붙으면 티켓 단계에서 거부 */
async function expectForbiddenWithin5s(c: Awaited<ReturnType<typeof openLive>>, t0: number) {
  await until(
    () => c.stateless.some((m) => m.type === 'forbidden') && c.closes.some((e) => e.code === 4403),
    5_000,
    'forbidden close',
  );
  const ms = Date.now() - t0;
  expect(ms).toBeLessThan(5_000);
  expect(c.stateless.some((m) => m.type === 'perm')).toBe(false); // 읽기 전용 전환이 아니다
  c.provider.destroy();
  return ms;
}
const grantOf = async (pid: string, subjectId: string) =>
  (
    await h.conn.pool.query<{ id: string }>(
      `SELECT id FROM page_grants WHERE page_id = $1 AND subject_id = $2`,
      [pid, subjectId],
    )
  ).rows[0]?.id;

describe('QA2 C2 COL-07·RT-07 볼 수 없게 되면 5초 안에 연결 종료', () => {
  it('COL-07 비공개 팀스페이스 직접 멤버를 빼면 5초 안에 forbidden + 4403 (읽기 전용 전환이 아니다)', async () => {
    const tsId = await teamspaceId('IT 보안');
    const pid = await pageId(h, '보안 정책');
    const add = await itOwner.api('POST', `/teamspaces/${tsId}/members`, {
      members: [{ subjectType: 'user', subjectId: kang.userId, role: 'member' }],
    });
    expect(add.status).toBe(200);
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: false });
    const t0 = Date.now();
    const del = await itOwner.api('DELETE', `/teamspaces/${tsId}/members/${kang.userId}`);
    expect(del.status).toBe(200);
    console.log(
      `QA2-C2 private member removed → closed in ${await expectForbiddenWithin5s(c, t0)}ms`,
    );
  });

  it('COL-07 공개 팀스페이스(비멤버 접근 없음)에서 멤버를 빼면 5초 안에 종료', async () => {
    const tsId = await teamspaceId('영업');
    const pid = await pageId(h, '바이어 목록');
    const yoonOwner = await h.conn.pool.query<{ subject_id: string }>(
      `SELECT subject_id FROM teamspace_members WHERE teamspace_id = $1 AND role = 'owner' AND subject_type = 'user' LIMIT 1`,
      [tsId],
    );
    const ownerHandle = (
      await h.conn.pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
        yoonOwner.rows[0]!.subject_id,
      ])
    ).rows[0]!.email.split('@')[0]!;
    const salesOwner = await login(h, ownerHandle);
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'none' WHERE id = $1`, [tsId]);
    const choi = await login(h, 'choi.jiwon'); // 생산관리 소속 (영업 비멤버)
    await salesOwner.api('POST', `/teamspaces/${tsId}/members`, {
      members: [{ subjectType: 'user', subjectId: choi.userId, role: 'member' }],
    });
    const c = await openLive(choi, pid);
    const t0 = Date.now();
    expect(
      (await salesOwner.api('DELETE', `/teamspaces/${tsId}/members/${choi.userId}`)).status,
    ).toBe(200);
    await expectForbiddenWithin5s(c, t0);
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'view' WHERE id = $1`, [tsId]);
    await h.perms.changed(ws, { scope: 'workspace' });
  });

  it('COL-07 그룹 경유 멤버: 그룹에서 빼면 5초 안에 종료', async () => {
    const tsId = await teamspaceId('IT 보안');
    const pid = await pageId(h, '계정 관리');
    const admin = await login(h, 'admin');
    const g = await admin.api('POST', '/groups', {
      name: `qa2-${uuidv7().slice(-6)}`,
      userIds: [kang.userId],
    });
    expect(g.status).toBeLessThan(300);
    const groupId = g.body.id as string;
    expect(
      (
        await itOwner.api('POST', `/teamspaces/${tsId}/members`, {
          members: [{ subjectType: 'group', subjectId: groupId, role: 'member' }],
        })
      ).status,
    ).toBe(200);
    const c = await openLive(kang, pid);
    const t0 = Date.now();
    const r = await admin.api('DELETE', `/groups/${groupId}/members`, { userIds: [kang.userId] });
    expect(r.status).toBe(200);
    await expectForbiddenWithin5s(c, t0);
  });

  it('COL-07 직접 부여 삭제: 비공개 팀스페이스 페이지에 준 부여를 지우면 5초 안에 종료', async () => {
    const pid = await pageId(h, '사고 대응 절차');
    const add = await itOwner.api('POST', `/pages/${pid}/grants`, {
      subjectType: 'user',
      subjectId: kang.userId,
      role: 'edit',
    });
    expect(add.status).toBe(200);
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: false });
    const t0 = Date.now();
    const grantId = await grantOf(pid, kang.userId);
    expect((await itOwner.api('DELETE', `/pages/${pid}/grants/${grantId}`)).status).toBe(200);
    await expectForbiddenWithin5s(c, t0);
  });

  it('COL-07 상속 끊기: 끄면 유효 부여가 복사돼 연결은 그대로, 복사된 부여를 지우면 5초 안에 종료', async () => {
    const parent = await pageId(h, '보안 정책');
    const pid = await pageId(h, '계정 관리'); // 보안 정책의 하위
    const add = await itOwner.api('POST', `/pages/${parent}/grants`, {
      subjectType: 'user',
      subjectId: kang.userId,
      role: 'view',
    });
    expect(add.status).toBe(200);
    const c = await openLive(kang, pid);
    expect(c.stateless.find((m) => m.type === 'connected')).toMatchObject({ readOnly: true });
    expect((await itOwner.api('PUT', `/pages/${pid}/inherit`, { inherit: false })).status).toBe(
      200,
    );
    await sleep(1_000);
    expect(c.closes).toHaveLength(0);
    const copied = await grantOf(pid, kang.userId);
    expect(copied).toBeTruthy();
    const t0 = Date.now();
    expect((await itOwner.api('DELETE', `/pages/${pid}/grants/${copied}`)).status).toBe(200);
    await expectForbiddenWithin5s(c, t0);
  });

  it('COL-07 휴지통: 페이지를 휴지통으로 보내면 열린 세션이 5초 안에 같은 방식으로 끊긴다', async () => {
    const pid = await pageId(h, '선적 일정');
    const c = await openLive(kang, pid);
    const t0 = Date.now();
    const salesOwnerId = (
      await h.conn.pool.query<{ subject_id: string }>(
        `SELECT tm.subject_id FROM teamspace_members tm JOIN teamspaces t ON t.id = tm.teamspace_id
          WHERE t.name = '영업' AND tm.role = 'owner' AND tm.subject_type = 'user' LIMIT 1`,
      )
    ).rows[0]!.subject_id;
    const handle = (
      await h.conn.pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [
        salesOwnerId,
      ])
    ).rows[0]!.email.split('@')[0]!;
    const so = await login(h, handle);
    expect((await so.api('DELETE', `/pages/${pid}`)).status).toBeLessThan(300);
    await expectForbiddenWithin5s(c, t0);
  });
});
