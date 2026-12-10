import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  clearRateLimits,
  login,
  pageId,
  startHarness,
  userId,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let ws: string;
let admin: Session; // 워크스페이스 소유자
let manager: Session; // 관리자
let jung: Session; // 영업 팀스페이스 소유자
let kang: Session; // 영업 멤버
let han: Session; // IT 보안 멤버
let kwon: Session; // IT

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  const s = await Promise.all(
    ['admin', 'manager', 'jung.hyejin', 'kang.dongwook', 'han.yuna', 'kwon.nari'].map((u) =>
      login(h, u),
    ),
  );
  [admin, manager, jung, kang, han, kwon] = s as [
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
const lastEvent = async (type: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM events WHERE workspace_id = $1 AND type = $2 ORDER BY seq DESC LIMIT 1',
      [ws, type],
    )
  ).rows[0];

describe('WS-02 팀스페이스 생성·설정', () => {
  it('WS-02 멤버 누구나 만들 수 있고 만든 사람이 소유자다 (이벤트 teamspace.created)', async () => {
    const r = await kang.api('POST', '/teamspaces', {
      name: '품질 개선 TF',
      icon: '🧪',
      visibility: 'open',
    });
    expect(r.status).toBe(201);
    expect(r.body.teamspace).toMatchObject({
      name: '품질 개선 TF',
      myRole: 'owner',
      memberRole: 'edit',
      nonmemberRole: 'view',
      memberCount: 1,
    });
    expect(r.body.teamspace.allowedActions).toEqual(
      expect.arrayContaining(['teamspace.manage', 'teamspace.archive']),
    );
    const ev = await lastEvent('teamspace.created');
    expect(Number(ev.seq)).toBe(r.body.seq);
    expect(ev.data.teamspace.name).toBe('품질 개선 TF');
  });
  it('WS-02 이름은 1~50자, 워크스페이스 안에서 고유 (대소문자 무시) → 400 / 409', async () => {
    expect((await kang.api('POST', '/teamspaces', { name: '' })).status).toBe(400);
    expect((await kang.api('POST', '/teamspaces', { name: 'x'.repeat(51) })).status).toBe(400);
    const dup = await han.api('POST', '/teamspaces', { name: '영업' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('TEAMSPACE_NAME_TAKEN');
    await kang.api('POST', '/teamspaces', { name: 'Alpha Team' });
    expect((await kang.api('POST', '/teamspaces', { name: 'alpha team' })).status).toBe(409);
  });
  it('WS-02 워크스페이스 설정이 "관리자만"이면 멤버는 403, 관리자는 만든다', async () => {
    await h.conn.pool.query(
      `UPDATE workspaces SET settings = settings || '{"teamspaceCreation":"admins"}' WHERE id = $1`,
      [ws],
    );
    expect((await kang.api('POST', '/teamspaces', { name: '막힘' })).status).toBe(403);
    expect((await manager.api('POST', '/teamspaces', { name: '관리자 팀' })).status).toBe(201);
    await h.conn.pool.query(
      `UPDATE workspaces SET settings = settings - 'teamspaceCreation' WHERE id = $1`,
      [ws],
    );
  });
  it('WS-02 비공개 팀스페이스는 비멤버에게 존재를 숨긴다 (목록·조회·트리 404), 관리자는 이름·멤버 수만', async () => {
    const it = await tsId('IT 보안');
    const list = (await kang.api('GET', '/teamspaces')).body.items.map((t: any) => t.name);
    expect(list).not.toContain('IT 보안');
    expect((await kang.api('GET', `/teamspaces/${it}`)).status).toBe(404);
    expect((await kang.api('GET', `/teamspaces/${it}/tree`)).status).toBe(404);
    const meta = await admin.api('GET', `/teamspaces/${it}`);
    expect(meta.status).toBe(200);
    expect(meta.body).toMatchObject({ name: 'IT 보안', myRole: null });
    expect((await admin.api('GET', `/teamspaces/${it}/tree`)).status).toBe(404);
    expect((await han.api('GET', `/teamspaces/${it}/tree`)).body.items.length).toBeGreaterThan(0);
  });
  it('WS-02 기본 권한: 비멤버 권한을 none으로 바꾸면 공개 팀스페이스 페이지도 못 본다, 멤버 권한 view면 편집 불가', async () => {
    const sales = await tsId('영업');
    const pid = await pageId(h, '바이어 목록');
    expect((await han.api('GET', `/pages/${pid}`)).status).toBe(200);
    expect(
      (await kang.api('PATCH', `/teamspaces/${sales}`, { nonmemberRole: 'none' })).status,
    ).toBe(403);
    const r = await jung.api('PATCH', `/teamspaces/${sales}`, {
      nonmemberRole: 'none',
      memberRole: 'view',
    });
    expect(r.status).toBe(200);
    expect((await han.api('GET', `/pages/${pid}`)).status).toBe(404);
    const asMember = await kang.api('GET', `/pages/${pid}`);
    expect(asMember.body.myRole).toBe('view');
    expect(asMember.body.allowedActions).not.toContain('page.edit');
    await jung.api('PATCH', `/teamspaces/${sales}`, { nonmemberRole: 'view', memberRole: 'edit' });
  });
  it('WS-02 보관하면 사이드바에서 빠지고 읽기 전용, 소유자·관리자가 해제한다 (멤버는 403)', async () => {
    const sales = await tsId('영업');
    const pid = await pageId(h, '바이어 목록');
    expect((await kang.api('POST', `/teamspaces/${sales}/archive`)).status).toBe(403);
    expect((await jung.api('POST', `/teamspaces/${sales}/archive`)).status).toBe(200);
    const boot = (await kang.api('GET', '/bootstrap')).body;
    expect(boot.teamspaces.map((t: any) => t.name)).not.toContain('영업');
    expect(
      (await kang.api('GET', '/teamspaces?archived=true')).body.items.map((t: any) => t.name),
    ).toContain('영업');
    const page = (await jung.api('GET', `/pages/${pid}`)).body;
    expect(page).toMatchObject({ myRole: 'view', readOnlyReason: 'archived' });
    expect((await jung.api('POST', '/pages', { teamspaceId: sales })).status).toBe(409);
    expect((await manager.api('POST', `/teamspaces/${sales}/unarchive`)).status).toBe(200);
    expect((await jung.api('GET', `/pages/${pid}`)).body.myRole).toBe('full');
  });
});

describe('WS-03 팀스페이스 멤버', () => {
  it('WS-03 소유자가 사용자·그룹을 추가하고 소유자를 지정한다. 그룹 소유자는 400, 없는 대상은 400', async () => {
    const { body } = await jung.api('POST', '/teamspaces', {
      name: '멤버 테스트',
      visibility: 'closed',
    });
    const id = body.teamspace.id;
    const group = (await h.conn.pool.query(`SELECT id FROM groups WHERE name = 'IT'`)).rows[0].id;
    const r = await jung.api('POST', `/teamspaces/${id}/members`, {
      members: [
        { subjectType: 'user', subjectId: kang.userId, role: 'owner' },
        { subjectType: 'group', subjectId: group },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.items.find((m: any) => m.subjectId === kang.userId).role).toBe('owner');
    expect(r.body.items.find((m: any) => m.subjectType === 'group')).toMatchObject({
      name: 'IT',
      role: 'member',
    });
    // 그룹 경유 멤버(han)는 이제 비공개 팀스페이스를 본다
    expect((await han.api('GET', `/teamspaces/${id}`)).body.myRole).toBe('member');
    expect(
      (
        await jung.api('POST', `/teamspaces/${id}/members`, {
          members: [{ subjectType: 'group', subjectId: group, role: 'owner' }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await jung.api('POST', `/teamspaces/${id}/members`, {
          members: [{ subjectType: 'user', subjectId: ws }],
        })
      ).status,
    ).toBe(400);
    const ev = await lastEvent('teamspace.member_changed');
    expect(ev.user_ids).toEqual(expect.arrayContaining([kang.userId, han.userId]));
  });
  it('WS-03 마지막 소유자는 제거·강등할 수 없다 (409), 멤버에서 빠지면 바로 볼 수 없다', async () => {
    const { body } = await jung.api('POST', '/teamspaces', {
      name: '소유자 테스트',
      visibility: 'closed',
    });
    const id = body.teamspace.id;
    expect(
      (await jung.api('PATCH', `/teamspaces/${id}/members/${jung.userId}`, { role: 'member' })).body
        .error.code,
    ).toBe('TEAMSPACE_LAST_OWNER');
    expect((await jung.api('DELETE', `/teamspaces/${id}/members/${jung.userId}`)).status).toBe(409);
    expect((await jung.api('POST', `/teamspaces/${id}/leave`)).status).toBe(409);
    await jung.api('POST', `/teamspaces/${id}/members`, {
      members: [{ subjectType: 'user', subjectId: kwon.userId }],
    });
    const page = await kwon.api('POST', '/pages', { teamspaceId: id, title: '비밀 메모' });
    expect(page.status).toBe(201);
    const r = await jung.api('DELETE', `/teamspaces/${id}/members/${kwon.userId}`);
    expect(r.status).toBe(200);
    expect((await kwon.api('GET', `/pages/${page.body.page.id}`)).status).toBe(404);
    expect((await kwon.api('GET', `/teamspaces/${id}`)).status).toBe(404);
    expect((await jung.api('DELETE', `/teamspaces/${id}/members/${kwon.userId}`)).status).toBe(404);
  });
  it('WS-03 공개 팀스페이스는 직접 참여·나가기, 비공개는 비멤버에게 404', async () => {
    const prod = await tsId('생산관리');
    const j = await kang.api('POST', `/teamspaces/${prod}/join`);
    expect(j.status).toBe(200);
    expect(j.body.teamspace.myRole).toBe('member');
    expect(
      (await kang.api('POST', '/pages', { teamspaceId: prod, title: '참여 후 최상위' })).status,
    ).toBe(201);
    const l = await kang.api('POST', `/teamspaces/${prod}/leave`);
    expect(l.body.teamspace.myRole).toBeNull();
    expect((await kang.api('POST', '/pages', { teamspaceId: prod })).status).toBe(403);
    expect((await kang.api('POST', `/teamspaces/${await tsId('IT 보안')}/join`)).status).toBe(404);
  });
  it('WS-03 사이드바 팀스페이스 순서·숨김은 사용자별이고 볼 수 없는 ID는 버린다', async () => {
    const ids = (await kang.api('GET', '/bootstrap')).body.teamspaces.map((t: any) => t.id);
    const reversed = [...ids].reverse();
    const it = await tsId('IT 보안');
    const r = await kang.api('PUT', '/me/sidebar', {
      teamspaceOrder: [it, ...reversed],
      hiddenTeamspaces: [reversed[0]],
    });
    expect(r.body.teamspaceOrder).toEqual(reversed);
    // QA B3: 숨긴 팀스페이스도 hidden:true로 남긴다 (다시 보이게 할 수 있게)
    const boot = (await kang.api('GET', '/bootstrap')).body.teamspaces;
    expect(boot.map((t: any) => t.id)).toEqual(reversed);
    expect(boot.filter((t: any) => t.hidden).map((t: any) => t.id)).toEqual([reversed[0]]);
    expect((await jung.api('GET', '/me/sidebar')).body.teamspaceOrder).toEqual([]);
    await kang.api('PUT', '/me/sidebar', { teamspaceOrder: [], hiddenTeamspaces: [] });
  });
  it('WS-02 삭제하면 페이지도 볼 수 없다 (소유자, 감사 로그)', async () => {
    const { body } = await han.api('POST', '/teamspaces', { name: '삭제 대상' });
    const p = await han.api('POST', '/pages', {
      teamspaceId: body.teamspace.id,
      title: '곧 사라짐',
    });
    expect((await kang.api('DELETE', `/teamspaces/${body.teamspace.id}`)).status).toBe(403);
    expect((await han.api('DELETE', `/teamspaces/${body.teamspace.id}`)).status).toBe(200);
    expect((await han.api('GET', `/pages/${p.body.page.id}`)).status).toBe(404);
    const audit = await h.conn.pool.query(
      `SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
      [body.teamspace.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['teamspace.created', 'teamspace.deleted']);
    void userId;
  });
});

describe('LINK-01·PERM-04 사용자 자동완성', () => {
  it('PERM-04 GET /users?q= 는 이름·영문·이메일 부분 일치, 비활성 사용자는 빠진다', async () => {
    const r = await kang.api('GET', '/users?q=지&limit=10');
    expect(r.status).toBe(200);
    const names = r.body.items.map((u: any) => u.name);
    expect(names).toEqual(expect.arrayContaining(['최지원', '서지후']));
    expect(r.body.items[0]).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        email: expect.any(String),
        avatarUrl: null,
      }),
    );
    expect((await kang.api('GET', '/users?q=junho')).body.items.map((u: any) => u.name)).toEqual([
      '임준호',
    ]);
    expect((await kang.api('GET', '/users?q=100%25')).body.items).toEqual([]);
    expect((await kang.api('GET', '/users?limit=3')).body.items).toHaveLength(3);
    expect((await kang.api('GET', '/users?limit=51')).status).toBe(400);
    const seo = await userId(h, 'seo.jihoo');
    await h.conn.pool.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [seo]);
    expect((await kang.api('GET', '/users?q=서지후')).body.items).toEqual([]);
    await h.conn.pool.query('UPDATE users SET deactivated_at = NULL WHERE id = $1', [seo]);
  });
});
