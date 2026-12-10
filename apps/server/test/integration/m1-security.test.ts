import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import { linkOidcUser } from '../../src/common/auth/oidc-link.js';
import {
  clearRateLimits,
  connectRt,
  login,
  openDoc,
  pageId,
  sleep,
  startHarness,
  until,
  type Harness,
  type Session,
} from './harness.js';

// M1 보안 검토 수정 (H1·H2·M1·L·확인 필요 항목)

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자
let choi: Session; // 생산관리 멤버
let kang: Session; // 영업 (생산관리 공개 비멤버 = view)
let han: Session; // IT 보안 멤버
let lim: Session; // IT 보안 소유자

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  const s = await Promise.all(
    ['park.minsu', 'choi.jiwon', 'kang.dongwook', 'han.yuna', 'lim.junho'].map((u) => login(h, u)),
  );
  [park, choi, kang, han, lim] = s as [Session, Session, Session, Session, Session];
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const tsId = async (name: string) =>
  (await h.conn.pool.query('SELECT id FROM teamspaces WHERE name = $1', [name])).rows[0]
    .id as string;
const grant = async (page: string, user: string, role: string) => {
  await h.conn.pool.query(
    `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, $5)`,
    [uuidv7(), ws, page, user, role],
  );
  await h.perms.changed(ws, { pageIds: [page] });
};
/** 상속을 끊은 페이지 (부여 = 주어진 사람 full만) */
async function restricted(parent: string, title: string, owner: Session) {
  const id = (await owner.api('POST', '/pages', { parentId: parent, title })).body.page.id;
  const r = (await h.conn.pool.query('SELECT ancestor_ids FROM pages WHERE id = $1', [id])).rows[0];
  await h.conn.pool.query(
    `UPDATE pages SET inherit = false, boundary_page_id = id, inherit_path = ARRAY[id] WHERE id = $1`,
    [id],
  );
  await h.conn.pool.query(
    `UPDATE search_docs SET boundary_page_id = $1, inherit_path = ARRAY[$1::uuid] WHERE page_id = $1`,
    [id],
  );
  void r;
  await grant(id, owner.userId, 'full');
  return id;
}

describe('H1 page.moved 누출', () => {
  it('PAGE-04 상속을 끊은 페이지를 순서 변경·이동해도 못 보는 사람은 제목을 받지 않는다', async () => {
    const parent = (
      await park.api('POST', '/pages', { teamspaceId: await tsId('생산관리'), title: 'H1 부모' })
    ).body.page.id;
    const other = (
      await park.api('POST', '/pages', {
        teamspaceId: await tsId('생산관리'),
        title: 'H1 다른 부모',
      })
    ).body.page.id;
    await park.api('POST', '/pages', { parentId: parent, title: '형제' });
    const x = await restricted(parent, '극비 X 제목', park);
    const bob = await connectRt(h, kang); // 부모는 보이고 X는 못 본다
    const alice = await connectRt(h, park);
    await Promise.all([bob.waitFor((f) => f.t === 'ready'), alice.waitFor((f) => f.t === 'ready')]);
    expect((await park.api('POST', `/pages/${x}/move`, { parentId: parent })).status).toBe(200); // 순서 변경(맨 끝)
    expect((await park.api('POST', `/pages/${x}/move`, { parentId: other })).status).toBe(200); // 다른 부모로
    await alice.waitFor(
      (f) => f.t === 'ev' && f.type === 'page.moved' && f.data.to.parentId === other,
    );
    await sleep(300);
    expect(JSON.stringify(bob.frames)).not.toContain('극비 X 제목');
    expect(bob.events().filter((e) => e.data.pageId === x)).toEqual([]);
    bob.close();
    alice.close();
  });
  it('PAGE-04 이전 위치에서만 보이던 사람은 제목 없는 page.removed_from_tree를 받는다', async () => {
    const y = (
      await lim.api('POST', '/pages', { teamspaceId: await tsId('IT 보안'), title: '잠깐 공개' })
    ).body.page.id;
    // 처음엔 공개 팀스페이스에 둔다 (lim을 생산관리 멤버로)
    await h.conn.pool.query(
      `INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role) VALUES ($1, 'user', $2, 'owner')`,
      [await tsId('생산관리'), lim.userId],
    );
    await h.perms.changed(ws, { userIds: [lim.userId] });
    const first = await lim.api('POST', `/pages/${y}/move`, {
      teamspaceId: await tsId('생산관리'),
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await kang.api('GET', `/pages/${y}`)).status).toBe(200);
    const bob = await connectRt(h, kang);
    const it = await connectRt(h, han);
    await Promise.all([bob.waitFor((f) => f.t === 'ready'), it.waitFor((f) => f.t === 'ready')]);
    // 비공개 팀스페이스로 되돌리면 kang은 더는 못 본다
    expect(
      (await lim.api('POST', `/pages/${y}/move`, { teamspaceId: await tsId('IT 보안') })).status,
    ).toBe(200);
    const removed = await bob.waitFor((f) => f.t === 'ev' && f.type === 'page.removed_from_tree');
    expect(removed.data).toEqual({
      pageId: y,
      fromParentId: null,
      teamspaceId: await tsId('생산관리'),
    });
    expect(JSON.stringify(bob.frames)).not.toContain('잠깐 공개');
    const moved = await it.waitFor(
      (f) => f.t === 'ev' && f.type === 'page.moved' && f.data.pageId === y,
    );
    expect(moved.data.page.title).toBe('잠깐 공개');
    expect(it.events().some((e) => e.type === 'page.removed_from_tree')).toBe(false);
    bob.close();
    it.close();
  });
});

describe('H2 숨은 하위 장악 방지', () => {
  it('PAGE-04 볼 수 없는 하위가 있으면 이동 거부(409 PAGE_MOVE_HIDDEN_DESCENDANTS, 개수만), 미리보기도 같은 이유', async () => {
    const top = (
      await choi.api('POST', '/pages', { teamspaceId: await tsId('생산관리'), title: 'H2 상위' })
    ).body.page.id;
    await grant(top, choi.userId, 'full');
    const hidden = await restricted(top, 'H2 숨은 하위', park); // choi는 못 본다
    void hidden;
    const r = await choi.api('POST', `/pages/${top}/move`, { private: true });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({
      code: 'PAGE_MOVE_HIDDEN_DESCENDANTS',
      details: { count: 1 },
    });
    expect(JSON.stringify(r.body)).not.toContain('H2 숨은 하위');
    const p = await choi.api('GET', `/pages/${top}/move-preview?private=true`);
    expect(p.body).toMatchObject({
      allowed: false,
      reason: 'hidden_descendants',
      hiddenDescendants: 1,
    });
    // 소유자(park)는 다 보므로 옮길 수 있다
    expect((await park.api('GET', `/pages/${top}/move-preview?private=true`)).body.allowed).toBe(
      true,
    );
  });
  it('PAGE-04 미리보기는 하위 전체 기준 늘어나는·줄어드는 사람과 사유를 준다', async () => {
    const top = (
      await park.api('POST', '/pages', {
        teamspaceId: await tsId('생산관리'),
        title: 'H2 미리보기',
      })
    ).body.page.id;
    const kid = (await park.api('POST', '/pages', { parentId: top, title: '하위' })).body.page.id;
    await grant(kid, han.userId, 'view');
    const r = await park.api('GET', `/pages/${top}/move-preview?private=true`);
    expect(r.body).toMatchObject({
      allowed: true,
      descendantCount: 1,
      hiddenDescendants: 0,
      approximate: false,
    });
    expect(r.body.reasons).toContain('to_private');
    expect(r.body.lostViewers).toBe(11); // park 말고 모두 (han은 하위 직접 부여가 있어 하위는 계속 보지만 루트는 잃는다)
    const sales = await park.api(
      'GET',
      `/pages/${top}/move-preview?parentId=${await pageId(h, '영업 매뉴얼')}`,
    );
    expect(sales.body).toMatchObject({ allowed: false, reason: 'forbidden_target' }); // 영업 비멤버: 새 부모 edit 없음
  });
});

describe('M1 fileId 끼워 넣기', () => {
  it('FILE-03 남의 파일 ID를 본문에 넣어도 첨부로 연결되지 않고 URL은 404, 서버 복제는 원본 기준 허용', async () => {
    const mine = (await park.api('POST', '/pages', { private: true, title: '파일 주인' })).body.page
      .id;
    const fileId = uuidv7();
    await h.conn.pool.query(
      `INSERT INTO files (id, workspace_id, page_id, uploader_id, storage_key, name, mime, size, status, detected_mime)
       VALUES ($1, $2, $3, $4, 'k', '비밀.png', 'image/png', 1, 'ready', 'image/png')`,
      [fileId, ws, mine, park.userId],
    );
    const attacker = (await kang.api('POST', '/pages', { private: true, title: '끼워 넣기' })).body
      .page.id;
    const c = await openDoc(h, kang, attacker);
    const img = new Y.XmlElement('image');
    img.setAttribute('fileId', fileId);
    img.setAttribute('blockId', '01JF0000000000000000000099');
    c.doc.getXmlFragment('default').insert(0, [img]);
    // M3·M4 보안 높음 1: 볼 수 없는 파일 노드는 저장 때 본문에서 지운다 (Y.Doc에도 반영)
    await until(() => c.doc.getXmlFragment('default').toJSON().indexOf(fileId) < 0, 8_000, 'scrub');
    expect(
      JSON.stringify(
        (
          await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [
            attacker,
          ])
        ).rows[0].content_json,
      ),
    ).not.toContain(fileId);
    expect(
      (await h.conn.pool.query('SELECT 1 FROM page_attachments WHERE page_id = $1', [attacker]))
        .rowCount,
    ).toBe(0);
    expect((await kang.api('GET', `/files/${fileId}/url`)).status).toBe(404);
    c.destroy();
    // 주인이 자기 페이지에 넣으면 연결된다 (원본 페이지 read)
    const own = await openDoc(h, park, mine);
    const img2 = new Y.XmlElement('image');
    img2.setAttribute('fileId', fileId);
    img2.setAttribute('blockId', '01JF0000000000000000000098');
    own.doc.getXmlFragment('default').insert(0, [img2]);
    await until(
      async () =>
        (await h.conn.pool.query('SELECT 1 FROM page_attachments WHERE page_id = $1', [mine]))
          .rowCount === 1,
      5_000,
      'owner attach',
    );
    own.destroy();
    await sleep(300);
    // 서버 복제(같은 사용자)는 원본 기준으로 허용
    const dup = await park.api('POST', `/pages/${mine}/duplicate`, {});
    expect(
      (
        await h.conn.pool.query('SELECT 1 FROM page_attachments WHERE page_id = $1', [
          dup.body.treeItem.id,
        ])
      ).rowCount,
    ).toBe(1);
  });
});

describe('확인 필요 1·2·L7', () => {
  it('PAGE-01 이미 쓰인 페이지 ID(휴지통·영구 삭제 포함)는 클라이언트가 다시 쓸 수 없다', async () => {
    const id = uuidv7();
    expect((await choi.api('POST', '/pages', { private: true, id })).status).toBe(201);
    await choi.api('DELETE', `/pages/${id}`);
    expect((await choi.api('POST', '/pages', { private: true, id })).status).toBe(409);
    await h.conn.pool.query('DELETE FROM pages WHERE id = $1', [id]); // 영구 삭제 → tombstone
    expect(
      (await h.conn.pool.query('SELECT 1 FROM page_tombstones WHERE id = $1', [id])).rowCount,
    ).toBe(1);
    expect((await choi.api('POST', '/pages', { private: true, id })).status).toBe(409);
  });
  it('COL-02 awareness의 user.id·name은 연결한 사용자 값으로 바뀐다 (위조 방지)', async () => {
    const pid = await pageId(h, '주간 회의록');
    const a = await openDoc(h, choi, pid);
    const b = await openDoc(h, park, pid);
    a.provider.setAwarenessField('user', { id: park.userId, name: '박민수(가짜)', color: 'red' });
    await until(
      () =>
        [...b.provider.awareness!.getStates().values()].some((s: any) => s.user?.color === 'red'),
      3_000,
      'awareness',
    );
    const seen = [...b.provider.awareness!.getStates().values()].find(
      (s: any) => s.user?.color === 'red',
    ) as any;
    expect(seen.user).toEqual({ id: choi.userId, name: '최지원', color: 'red' });
    a.destroy();
    b.destroy();
  });
  it('L7 공개 collab 포트의 /internal 은 404, 내부 포트만 명령을 받는다', async () => {
    const pid = await pageId(h, '주간 회의록');
    const pub = (h.collab.server.address() as AddressInfo).port;
    const body = JSON.stringify({
      type: 'remove_blocks',
      payload: { blockIds: ['x'] },
      actorId: park.userId,
      reason: 'move_blocks',
    });
    const headers = {
      authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
      'content-type': 'application/json',
    };
    expect(
      (
        await fetch(`http://127.0.0.1:${pub}/internal/docs/${pid}/commands`, {
          method: 'POST',
          headers,
          body,
        })
      ).status,
    ).toBe(404);
    const internal = (h.collab.internalServer.address() as AddressInfo).port;
    expect(
      (
        await fetch(`http://127.0.0.1:${internal}/internal/docs/${pid}/commands`, {
          method: 'POST',
          headers,
          body,
        })
      ).status,
    ).toBe(200);
  });
});

describe('확인 필요 5 OIDC 계정 연결', () => {
  it('AUTH-02 처음엔 이메일로 시드 계정에 oid를 붙이고, 이후 식별은 oid만 (이메일이 바뀌어도 같은 사람)', async () => {
    const first = await linkOidcUser(
      h.conn.db,
      ws,
      'entra',
      {
        subject: 's1',
        oid: 'oid-han',
        tid: null,
        email: 'han.yuna@sae-a.test',
        name: '한유나',
        groups: [],
        guest: false,
      },
      { allowEmailLink: true },
    );
    expect(first).toMatchObject({ userId: han.userId, linked: true, created: false });
    const again = await linkOidcUser(
      h.conn.db,
      ws,
      'entra',
      {
        subject: 's1',
        oid: 'oid-han',
        tid: null,
        email: 'renamed@sae-a.test',
        name: '한유나',
        groups: [],
        guest: false,
      },
      { allowEmailLink: true },
    );
    expect(again.userId).toBe(han.userId);
    // 같은 이메일이라도 oid가 다르면 이메일로 합치지 않는다
    await expect(
      linkOidcUser(
        h.conn.db,
        ws,
        'entra',
        {
          subject: 's2',
          oid: 'oid-other',
          tid: null,
          email: 'han.yuna@sae-a.test',
          name: 'x',
          groups: [],
          guest: false,
        },
        { allowEmailLink: true },
      ),
    ).rejects.toThrow();
    // 운영(allowEmailLink=false): 시드 계정에 붙이지 않고 새 계정
    const fresh = await linkOidcUser(
      h.conn.db,
      ws,
      'entra',
      {
        subject: 's3',
        oid: 'oid-new',
        tid: null,
        email: 'new.person@sae-a.test',
        name: '신입',
        groups: [],
        guest: false,
      },
      { allowEmailLink: false },
    );
    expect(fresh.created).toBe(true);
  });
});

describe('L1·L6', () => {
  it('L1 삭제된 팀스페이스의 페이지는 직접 부여가 있어도 목록(즐겨찾기·공유받은)에 나오지 않는다', async () => {
    const t = (await han.api('POST', '/teamspaces', { name: 'L1 삭제 예정', visibility: 'closed' }))
      .body.teamspace.id;
    const p = (await han.api('POST', '/pages', { teamspaceId: t, title: 'L1 페이지' })).body.page
      .id;
    await grant(p, kang.userId, 'view');
    expect((await kang.api('PUT', '/me/favorites', { pageIds: [p] })).body.items).toHaveLength(1);
    expect((await kang.api('GET', '/shared-with-me')).body.items.map((i: any) => i.id)).toContain(
      p,
    );
    await han.api('DELETE', `/teamspaces/${t}`);
    expect((await kang.api('GET', '/me/favorites')).body.items).toEqual([]);
    expect(
      (await kang.api('GET', '/shared-with-me')).body.items.map((i: any) => i.id),
    ).not.toContain(p);
    expect((await kang.api('GET', `/pages/${p}`)).status).toBe(404);
  });
  it('L6 세션 신호를 놓쳐도 주기 확인으로 공동 편집 연결을 끊는다', async () => {
    const { createCollabServer } = await import('../../src/collab/server.js');
    const { createLogger } = await import('../../src/common/infra/logger.js');
    const c2 = createCollabServer({
      config: h.config,
      connections: h.conn,
      logger: createLogger('collab', 'silent'),
      version: 't',
      sessionCheckMs: 200,
    });
    await c2.start();
    await new Promise<void>((r) => c2.server.listen(0, '127.0.0.1', r));
    const url = `ws://127.0.0.1:${(c2.server.address() as AddressInfo).port}/collab`;
    const s = await login(h, 'seo.jihoo');
    const d = await openDoc({ ...h, collabUrl: url }, s, await pageId(h, '주간 회의록'));
    // Redis 신호 없이 DB에서만 폐기
    await h.conn.pool.query(
      `UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE email = 'seo.jihoo@sae-a.test')`,
    );
    await until(
      () => d.closeReason !== null || !d.provider.isAuthenticated,
      3_000,
      'session check close',
    );
    d.destroy();
    await c2.close();
  });
});
