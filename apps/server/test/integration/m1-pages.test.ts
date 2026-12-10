import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { DUPLICATE_SYNC_MAX } from '@libro/shared';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  pageId,
  startHarness,
  until,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let kang: Session; // 영업, 생산관리 비멤버 (view)
let han: Session; // IT 보안
let admin: Session;
let manager: Session;

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  const s = await Promise.all(
    ['park.minsu', 'choi.jiwon', 'kang.dongwook', 'han.yuna', 'admin', 'manager'].map((u) =>
      login(h, u),
    ),
  );
  [park, choi, kang, han, admin, manager] = s as [
    Session,
    Session,
    Session,
    Session,
    Session,
    Session,
  ];
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const tsId = async (name: string) =>
  (await h.conn.pool.query('SELECT id FROM teamspaces WHERE name = $1', [name])).rows[0]
    .id as string;
const row = async (id: string) =>
  (await h.conn.pool.query('SELECT * FROM pages WHERE id = $1', [id])).rows[0];
const eventsOf = async (type: string, pid: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM events WHERE workspace_id = $1 AND type = $2 AND $3 = ANY(page_ids) ORDER BY seq',
      [ws, type, pid],
    )
  ).rows;

describe('PAGE-01 페이지 생성', () => {
  it('PAGE-01 부모에 edit 이상이면 하위 페이지를 만들고, 트리·이벤트에 바로 나타난다', async () => {
    const parent = await pageId(h, '주간 회의록');
    const rt = await connectRt(h, park);
    await rt.waitFor((f) => f.t === 'ready');
    const r = await choi.api('POST', '/pages', { parentId: parent, title: '12월 3주차 회의' });
    expect(r.status).toBe(201);
    expect(r.body.page).toMatchObject({
      title: '12월 3주차 회의',
      parentId: parent,
      myRole: 'edit',
      font: 'default',
    });
    expect(r.body.treeItem).toMatchObject({
      parentId: parent,
      hasChildren: false,
      inherit: true,
      kind: 'page',
    });
    expect(r.body.page.breadcrumb.items.at(-1).title).toBe('12월 3주차 회의');
    const ev = await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'page.created' && f.data.page.id === r.body.page.id,
    );
    expect(ev.seq).toBe(r.body.seq);
    const tree = await park.api(
      'GET',
      `/teamspaces/${await tsId('생산관리')}/tree?parentId=${parent}`,
    );
    expect(tree.body.items.map((i: any) => i.title)).toContain('12월 3주차 회의');
    // 새 문서는 editor 스키마의 빈 문단 + 제목
    const doc = (
      await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [
        r.body.page.id,
      ])
    ).rows[0];
    expect(doc.content_json.type).toBe('doc');
    rt.close();
  });
  it('PAGE-01 보기 권한자는 403, 볼 수 없는 부모는 404, 팀스페이스 최상위는 멤버만(비멤버 403)', async () => {
    const parent = await pageId(h, '주간 회의록');
    expect((await kang.api('POST', '/pages', { parentId: parent })).status).toBe(403);
    expect(
      (await kang.api('POST', '/pages', { parentId: await pageId(h, '보안 정책') })).status,
    ).toBe(404);
    expect((await kang.api('POST', '/pages', { parentId: uuidv7() })).status).toBe(404);
    expect((await kang.api('POST', '/pages', { teamspaceId: await tsId('생산관리') })).status).toBe(
      403,
    );
    expect((await choi.api('POST', '/pages', { teamspaceId: await tsId('생산관리') })).status).toBe(
      201,
    );
    expect((await admin.api('POST', '/pages', { teamspaceId: await tsId('IT 보안') })).status).toBe(
      403,
    );
  });
  it('PAGE-01 400: 위치가 없거나 둘 이상, 제목 201자', async () => {
    expect((await choi.api('POST', '/pages', {})).status).toBe(400);
    expect(
      (await choi.api('POST', '/pages', { private: true, teamspaceId: await tsId('생산관리') }))
        .status,
    ).toBe(400);
    expect(
      (await choi.api('POST', '/pages', { private: true, title: 'x'.repeat(201) })).status,
    ).toBe(400);
  });
  it('PAGE-01 개인 공간 페이지는 나만 보고, 형제 위치(afterId·beforeId)를 지킨다', async () => {
    const a = (await choi.api('POST', '/pages', { private: true, title: 'A' })).body.page.id;
    const c = (await choi.api('POST', '/pages', { private: true, title: 'C' })).body.page.id;
    await choi.api('POST', '/pages', { private: true, title: 'B', afterId: a });
    await choi.api('POST', '/pages', { private: true, title: '0', beforeId: a });
    const tree = await choi.api('GET', '/private/tree');
    expect(tree.body.items.map((i: any) => i.title)).toEqual(['0', 'A', 'B', 'C']);
    expect((await kang.api('GET', `/pages/${c}`)).status).toBe(404);
    expect(
      (await choi.api('POST', '/pages', { private: true, afterId: await pageId(h, '주간 회의록') }))
        .status,
    ).toBe(400);
  });
  it('PAGE-01 Idempotency-Key 재시도는 같은 페이지, 본문이 다르면 409', async () => {
    const key = `k-${uuidv7()}`;
    const body = { private: true as const, title: '재시도' };
    const a = await choi.api('POST', '/pages', body, { 'idempotency-key': key });
    const b = await choi.api('POST', '/pages', body, { 'idempotency-key': key });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(b.body.page.id).toBe(a.body.page.id);
    expect(
      (await choi.api('POST', '/pages', { ...body, title: '다름' }, { 'idempotency-key': key }))
        .status,
    ).toBe(409);
  });
  it('TPL-02 템플릿으로 만들면 템플릿 본문이 들어간다', async () => {
    const tpl = (await h.conn.pool.query(`SELECT id FROM templates WHERE name = '회의록'`)).rows[0]
      .id;
    const r = await choi.api('POST', '/pages', {
      private: true,
      title: '템플릿 회의',
      templateId: tpl,
    });
    expect(JSON.stringify(r.body.page.contentJson)).toContain('결정 사항');
    expect((await choi.api('POST', '/pages', { private: true, templateId: uuidv7() })).status).toBe(
      404,
    );
  });
});

describe('PAGE-02·05 메타 수정·잠금', () => {
  it('PAGE-02 아이콘·커버·글꼴·전체 폭을 바꾸면 page.updated 이벤트, 보기 권한자는 403', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const r = await choi.api('PATCH', `/pages/${pid}`, {
      icon: { type: 'emoji', value: '🧵' },
      cover: { type: 'preset', id: 'gradient-2' },
      font: 'serif',
      fullWidth: true,
    });
    expect(r.status).toBe(200);
    expect(r.body.page).toMatchObject({
      icon: { type: 'emoji', value: '🧵' },
      font: 'serif',
      fullWidth: true,
    });
    const ev = (await eventsOf('page.updated', pid)).at(-1);
    expect(ev.data.changes).toMatchObject({ font: 'serif', fullWidth: true });
    expect((await kang.api('PATCH', `/pages/${pid}`, { smallText: true })).status).toBe(403);
    expect((await choi.api('PATCH', `/pages/${pid}`, { title: 'x' })).status).toBe(400);
    expect(
      (await choi.api('PATCH', `/pages/${pid}`, { icon: { type: 'file', fileId: uuidv7() } }))
        .status,
    ).toBe(400);
  });
  it('PAGE-05 잠금은 full만, 잠기면 본문·아이콘 편집 불가(PAGE_LOCKED), 댓글 권한은 그대로, 해제도 full', async () => {
    const pid = await pageId(h, '불량 유형');
    expect((await choi.api('PATCH', `/pages/${pid}`, { locked: true })).status).toBe(403);
    const lock = await park.api('PATCH', `/pages/${pid}`, { locked: true });
    expect(lock.body.page.locked.by.name).toBe('박민수');
    const p = (await choi.api('GET', `/pages/${pid}`)).body;
    expect(p.readOnlyReason).toBe('locked');
    expect(p.allowedActions).toContain('comment.create');
    expect(p.allowedActions).not.toContain('page.edit');
    const blocked = await choi.api('PATCH', `/pages/${pid}`, { icon: null });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('PAGE_LOCKED');
    const t = await choi.api('POST', '/collab/tickets', { pageId: pid });
    expect(t.body.readOnly).toBe(true);
    expect(
      (await park.api('PATCH', `/pages/${pid}`, { locked: false })).body.page.locked,
    ).toBeNull();
  });
});

describe('PAGE-03 트리', () => {
  it('PAGE-03 자식을 지연 로딩하고 hasChildren, 200개 단위 cursor, 상속 끊은 페이지는 inherit=false', async () => {
    const pts = await tsId('경영지원');
    const root = await park.api('GET', `/teamspaces/${pts}/tree`);
    const hr = root.body.items.find((i: any) => i.title === '인사');
    expect(hr.hasChildren).toBe(false); // 박민수는 제한 페이지를 못 본다
    const adminRoot = await admin.api('GET', `/teamspaces/${pts}/tree`);
    expect(adminRoot.body.items.find((i: any) => i.title === '인사').hasChildren).toBe(true);
    const kids = await admin.api('GET', `/teamspaces/${pts}/tree?parentId=${hr.id}`);
    expect(kids.body.items[0]).toMatchObject({ title: '인사 평가 기준 (제한)', inherit: false });
    const p1 = await admin.api('GET', `/teamspaces/${pts}/tree?limit=2`);
    expect(p1.body.items).toHaveLength(2);
    const p2 = await admin.api(
      'GET',
      `/teamspaces/${pts}/tree?limit=2&cursor=${p1.body.nextCursor}`,
    );
    expect(p2.body.items.map((i: any) => i.id)).not.toContain(p1.body.items[0].id);
    expect((await admin.api('GET', `/teamspaces/${pts}/tree?cursor=garbage`)).status).toBe(400);
    // 다른 팀스페이스의 부모 ID는 404
    expect(
      (await admin.api('GET', `/teamspaces/${pts}/tree?parentId=${await pageId(h, '주간 회의록')}`))
        .status,
    ).toBe(404);
  });
  it('PAGE-03 볼 수 없는 부모 아래의 볼 수 있는 페이지는 "공유받은 페이지"에 나온다', async () => {
    const child = await pageId(h, '2026 평가 일정');
    await h.conn.pool.query(
      `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, 'view')`,
      [uuidv7(), ws, child, kang.userId],
    );
    await h.perms.changed(ws, { pageIds: [child] });
    const shared = await kang.api('GET', '/shared-with-me');
    expect(shared.body.items.map((i: any) => i.title)).toContain('2026 평가 일정');
    expect(shared.body.items.find((i: any) => i.title === '2026 평가 일정').teamspaceName).toBe(
      '경영지원',
    );
    expect(shared.body.items.map((i: any) => i.title)).not.toContain('회사 규정');
    // PAGE-06 이동 경로: 볼 수 없는 상위는 제목 없이
    const bc = await kang.api('GET', `/pages/${child}/breadcrumb`);
    expect(bc.body.root).toMatchObject({ type: 'teamspace', name: '경영지원' });
    expect(bc.body.items).toEqual([
      expect.objectContaining({ hidden: false, title: '인사' }),
      { hidden: true },
      expect.objectContaining({ hidden: false, title: '2026 평가 일정' }),
    ]);
    expect(JSON.stringify(bc.body)).not.toContain('인사 평가 기준');
  });
});

describe('PAGE-04 이동', () => {
  it('PAGE-04 다른 부모로 옮기면 하위의 ancestor_ids·inherit_path·팀스페이스가 함께 바뀌고 page.moved 이벤트', async () => {
    const src = (
      await park.api('POST', '/pages', { teamspaceId: await tsId('생산관리'), title: '옮길 묶음' })
    ).body.page.id;
    const kid = (await park.api('POST', '/pages', { parentId: src, title: '하위' })).body.page.id;
    const grand = (await park.api('POST', '/pages', { parentId: kid, title: '손자' })).body.page.id;
    const dest = await pageId(h, '영업 매뉴얼');
    // 대상 팀스페이스 멤버가 아니면(새 부모 view) 403
    expect((await park.api('POST', `/pages/${src}/move`, { parentId: dest })).status).toBe(403);
    await h.conn.pool.query(
      `INSERT INTO teamspace_members (teamspace_id, subject_type, subject_id, role) VALUES ($1, 'user', $2, 'member')`,
      [await tsId('영업'), park.userId],
    );
    await h.perms.changed(ws, { userIds: [park.userId] });
    const prev = await park.api('GET', `/pages/${src}/move-preview?parentId=${dest}`);
    expect(prev.body).toMatchObject({ allowed: true, crossTeamspace: true, descendantCount: 2 });
    // 공개 → 공개라 볼 수 있는 사람은 같다. 개인 공간으로 옮기면 박민수 말고는 모두 잃는다
    expect(prev.body).toMatchObject({ gainedViewers: 0, lostViewers: 0 });
    const toPrivate = await park.api('GET', `/pages/${src}/move-preview?private=true`);
    expect(toPrivate.body).toMatchObject({ allowed: true, gainedViewers: 0, lostViewers: 11 });
    const r = await park.api('POST', `/pages/${src}/move`, { parentId: dest });
    expect(r.status).toBe(200);
    expect(r.body.to).toMatchObject({ parentId: dest, teamspaceId: await tsId('영업') });
    const d = await row(dest);
    const g = await row(grand);
    expect(g.ancestor_ids).toEqual([...d.ancestor_ids, dest, src, kid]);
    expect(g.inherit_path).toEqual([...d.inherit_path, src, kid, grand]);
    expect(g.teamspace_id).toBe(await tsId('영업'));
    expect(g.depth).toBe(d.depth + 3);
    const s = (
      await h.conn.pool.query(
        'SELECT teamspace_id, inherit_path FROM search_docs WHERE page_id = $1',
        [grand],
      )
    ).rows[0];
    expect(s.inherit_path).toEqual(g.inherit_path);
    const ev = (await eventsOf('page.moved', src)).at(-1);
    expect(ev.data).toMatchObject({ pageId: src, descendantCount: 2, to: { parentId: dest } });
    expect(
      (
        await h.conn.pool.query(
          `SELECT 1 FROM audit_logs WHERE action = 'page.moved_across' AND target_id = $1`,
          [src],
        )
      ).rowCount,
    ).toBe(1);
  });
  it('PAGE-04 자기 자신·하위로는 409, 편집자는 403(full 필요), 같은 부모 안 순서 바꾸기', async () => {
    const a = (await park.api('POST', '/pages', { private: true, title: '가' })).body.page.id;
    const b = (await park.api('POST', '/pages', { parentId: a, title: '나' })).body.page.id;
    const c = (await park.api('POST', '/pages', { private: true, title: '다' })).body.page.id;
    expect((await park.api('POST', `/pages/${a}/move`, { parentId: b })).body.error.code).toBe(
      'PAGE_MOVE_CYCLE',
    );
    expect((await park.api('POST', `/pages/${a}/move`, { parentId: a })).status).toBe(409);
    expect((await park.api('GET', `/pages/${a}/move-preview?parentId=${b}`)).body).toMatchObject({
      allowed: false,
      reason: 'cycle',
    });
    expect(
      (await park.api('POST', `/pages/${c}/move`, { private: true, beforeId: a })).status,
    ).toBe(200);
    expect(
      (await park.api('GET', '/private/tree')).body.items.map((i: any) => i.title).slice(0, 2),
    ).toEqual(['다', '가']);
    const m = await pageId(h, '12월 1주차 회의');
    expect((await choi.api('POST', `/pages/${m}/move`, { private: true })).status).toBe(403);
    expect((await park.api('POST', `/pages/${m}/move`, {})).status).toBe(400);
  });
});

describe('PAGE-05 복제', () => {
  it('PAGE-05 하위 포함 복제, 제목 뒤 "(사본)", 직접 부여는 복사하지 않고 새 위치 상속', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    await h.conn.pool.query(
      `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, 'edit')`,
      [uuidv7(), ws, pid, han.userId],
    );
    const r = await choi.api('POST', `/pages/${pid}/duplicate`, {});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mode: 'sync', count: 2 });
    expect(r.body.treeItem.title).toBe('품질 관리 매뉴얼 (사본)');
    const copy = r.body.treeItem.id;
    expect(
      (
        await h.conn.pool.query('SELECT count(*)::int n FROM page_grants WHERE page_id = $1', [
          copy,
        ])
      ).rows[0].n,
    ).toBe(0);
    const kids = await choi.api(
      'GET',
      `/teamspaces/${await tsId('생산관리')}/tree?parentId=${copy}`,
    );
    expect(kids.body.items.map((i: any) => i.title)).toEqual(['불량 유형']);
    const doc = (
      await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [copy])
    ).rows[0];
    expect(JSON.stringify(doc.content_json)).toContain('봉제 불량');
    const one = await choi.api('POST', `/pages/${pid}/duplicate`, {
      includeChildren: false,
      private: true,
    });
    expect(one.body.count).toBe(1);
    expect((await kang.api('POST', `/pages/${pid}/duplicate`, {})).status).toBe(403);
  });
  it(`PAGE-05 ${DUPLICATE_SYNC_MAX}페이지를 넘으면 worker 작업으로 복제하고 job.completed를 보낸다`, async () => {
    const root = (await park.api('POST', '/pages', { private: true, title: '큰 트리' })).body.page
      .id;
    const r = await row(root);
    await h.conn.pool.query(
      `INSERT INTO pages (id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, title, inherit_path, ancestor_ids, depth, created_by)
       SELECT gen_random_uuid(), $1, NULL, $2, $3, 'a' || lpad(g::text, 4, '0'), '자식 ' || g, ARRAY[]::uuid[], $4::uuid[] || $3::uuid, 1, $2
         FROM generate_series(1, $5) g`,
      [ws, park.userId, root, r.ancestor_ids, DUPLICATE_SYNC_MAX],
    );
    await h.conn.pool.query(
      `UPDATE pages SET inherit_path = ARRAY[$1::uuid, id] WHERE parent_id = $1`,
      [root],
    );
    await h.perms.changed(ws, { scope: 'workspace' });
    const dup = await park.api('POST', `/pages/${root}/duplicate`, {});
    expect(dup.body).toMatchObject({ mode: 'async', count: DUPLICATE_SYNC_MAX + 1 });
    const worker = createJobRunner({
      config: h.config,
      connections: h.conn,
      version: 't',
      logger: createLogger('worker', 'silent'),
    });
    await worker.runner.runBatch(5);
    const done = (
      await h.conn.pool.query(
        `SELECT data FROM events WHERE type = 'job.completed' AND $1 = ANY(user_ids) ORDER BY seq DESC LIMIT 1`,
        [park.userId],
      )
    ).rows[0];
    expect(done.data).toMatchObject({
      jobId: dup.body.jobId,
      kind: 'page.duplicate',
      result: { count: DUPLICATE_SYNC_MAX + 1 },
    });
    const copyId = done.data.result.pageId;
    expect(
      (
        await h.conn.pool.query(`SELECT count(*)::int n FROM pages WHERE $1 = ANY(ancestor_ids)`, [
          copyId,
        ])
      ).rows[0].n,
    ).toBe(DUPLICATE_SYNC_MAX);
    await worker.mail.close();
  }, 120_000);
});

describe('PAGE-06·07 정보·즐겨찾기·최근·홈', () => {
  it('PAGE-06 페이지 정보: 만든 사람, 글자 수, 블록 수', async () => {
    const r = await choi.api('GET', `/pages/${await pageId(h, '근태 규정')}/info`);
    expect(r.body.createdBy.name).toBe('김세아');
    expect(r.body.charCount).toBeGreaterThan(20);
    expect(r.body.charCountWithSpaces).toBeGreaterThan(r.body.charCount);
    expect(r.body.blockCount).toBe(2);
  });
  it('PAGE-07 즐겨찾기는 전체 목록 교체·정렬, 볼 수 없는 페이지는 빠지고 권한을 잃으면 숨는다', async () => {
    const a = await pageId(h, '근태 규정');
    const b = await pageId(h, '바이어 목록');
    const secret = await pageId(h, '보안 정책');
    const r = await kang.api('PUT', '/me/favorites', { pageIds: [b, secret, a] });
    expect(r.body.items.map((i: any) => i.pageId)).toEqual([b, a]);
    expect(
      (await kang.api('PUT', '/me/favorites', { pageIds: [a, b] })).body.items.map(
        (i: any) => i.pageId,
      ),
    ).toEqual([a, b]);
    await h.conn.pool.query(
      `UPDATE teamspaces SET nonmember_role = 'none' WHERE name = '경영지원'`,
    );
    await h.perms.changed(ws, { scope: 'workspace' });
    expect((await kang.api('GET', '/me/favorites')).body.items.map((i: any) => i.pageId)).toEqual([
      b,
    ]);
    expect((await kang.api('GET', '/bootstrap')).body.favorites.map((f: any) => f.pageId)).toEqual([
      b,
    ]);
    await h.conn.pool.query(
      `UPDATE teamspaces SET nonmember_role = 'view' WHERE name = '경영지원'`,
    );
    await h.perms.changed(ws, { scope: 'workspace' });
    expect((await kang.api('GET', '/me/favorites')).body.items).toHaveLength(2);
  });
  it('PAGE-07 방문 기록(최근 50) → 홈의 최근 방문·내가 편집·나를 멘션', async () => {
    const a = await pageId(h, '출장 규정');
    const b = await pageId(h, '선적 일정');
    expect((await manager.api('POST', `/pages/${a}/visit`)).status).toBe(204);
    expect((await manager.api('POST', `/pages/${b}/visit`)).status).toBe(204);
    expect((await manager.api('POST', `/pages/${await pageId(h, '보안 정책')}/visit`)).status).toBe(
      404,
    );
    const rec = await manager.api('GET', '/me/recent?limit=5');
    expect(rec.body.items.map((i: any) => i.page.id).slice(0, 2)).toEqual([b, a]);
    expect(rec.body.items[0].page.teamspace.name).toBe('영업');
    expect((await manager.api('GET', '/me/recent?limit=51')).status).toBe(400);
    await h.conn.pool.query(
      `INSERT INTO page_mentions (page_id, user_id, block_id, workspace_id, mentioned_by) VALUES ($1, $2, 'B1', $3, $4)`,
      [a, manager.userId, ws, choi.userId],
    );
    const mine = (await manager.api('POST', '/pages', { private: true, title: '내가 쓴 글' })).body
      .page.id;
    const home = await manager.api('GET', '/home');
    expect(home.body.recentVisits[0].page.id).toBe(b);
    expect(home.body.recentlyEdited.map((e: any) => e.page.id)).toContain(mine);
    expect(home.body.mentions[0]).toMatchObject({ blockId: 'B1', mentionedBy: { name: '최지원' } });
    expect(home.body.reviewsDue).toEqual([]);
  });
});

describe('VER-04 휴지통으로', () => {
  it('VER-04 하위 포함 휴지통, 이후 404, page.trashed는 볼 수 있던 사람에게 간다, 편집자는 403', async () => {
    const p = (
      await park.api('POST', '/pages', {
        teamspaceId: await tsId('생산관리'),
        title: '지울 페이지',
      })
    ).body.page.id;
    const k = (await park.api('POST', '/pages', { parentId: p, title: '지울 하위' })).body.page.id;
    expect((await choi.api('DELETE', `/pages/${p}`)).status).toBe(403);
    const viewer = await connectRt(h, kang);
    await viewer.waitFor((f) => f.t === 'ready');
    const r = await park.api('DELETE', `/pages/${p}`);
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(2);
    expect((await park.api('GET', `/pages/${k}`)).status).toBe(404);
    const ev = await viewer.waitFor((f) => f.t === 'ev' && f.type === 'page.trashed');
    expect(ev.data).toEqual({ rootId: p, parentId: null, teamspaceId: await tsId('생산관리') });
    expect(
      (await h.conn.pool.query('SELECT deleted FROM search_docs WHERE page_id = $1', [k])).rows[0]
        .deleted,
    ).toBe(true);
    viewer.close();
  });
});

describe('BLK-06 블록을 다른 페이지로', () => {
  it('BLK-06 원본·대상 page.edit이면 블록이 옮겨진다 (collab 내부 명령), 대상 권한이 없으면 404', async () => {
    const src = (await choi.api('POST', '/pages', { private: true, title: '원본' })).body.page.id;
    const dst = (await choi.api('POST', '/pages', { private: true, title: '대상' })).body.page.id;
    const port = new URL(h.config.LIBRO_COLLAB_INTERNAL_URL).port;
    const content = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000001' },
          content: [{ type: 'text', text: '남는 문단' }],
        },
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000002' },
          content: [{ type: 'text', text: '옮길 문단' }],
        },
      ],
    };
    const put = await fetch(`http://127.0.0.1:${port}/internal/docs/${src}/commands`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: 'replace_content',
        payload: { contentJson: content },
        actorId: choi.userId,
        reason: 'template',
      }),
    });
    expect(put.status).toBe(200);
    const r = await choi.api('POST', `/pages/${src}/blocks/move-to`, {
      targetPageId: dst,
      blockIds: ['01JF0000000000000000000002'],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ moved: 1, targetPageId: dst });
    const text = async (id: string) =>
      (await h.conn.pool.query('SELECT text_content FROM page_documents WHERE page_id = $1', [id]))
        .rows[0].text_content as string;
    await until(async () => (await text(dst)).includes('옮길 문단'), 3_000, 'target');
    expect(await text(src)).not.toContain('옮길 문단');
    expect(await text(src)).toContain('남는 문단');
    expect(
      (
        await choi.api('POST', `/pages/${src}/blocks/move-to`, {
          targetPageId: await pageId(h, '보안 정책'),
          blockIds: ['01JF0000000000000000000001'],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await choi.api('POST', `/pages/${src}/blocks/move-to`, {
          targetPageId: dst,
          blockIds: ['nope'],
        })
      ).status,
    ).toBe(400);
  });
});
