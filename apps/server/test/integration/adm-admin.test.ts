import sharp from 'sharp';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { csvCell } from '../../src/modules/admin/audit-logs.controller.js';
import { collabConnKey } from '../../src/collab/connection-limit.js';
import { createApiApp } from '../../src/roles/api.js';
import { createLogger } from '../../src/common/infra/logger.js';
import {
  clearRateLimits,
  client,
  connectRt,
  login,
  openDoc,
  ORIGIN,
  PASSWORD,
  pageId,
  startHarness,
  until,
  userId,
  type Harness,
  type Session,
} from './harness.js';

// ADM-01~05 관리 화면 서버 (04 §9.2 관리, 03 §18·§19.2)

let h: Harness;
let owner: Session; // admin@ (워크스페이스 소유자)
let admin: Session; // manager@ (관리자)
let member: Session; // kang.dongwook (멤버)
let closedTs: string;

const auditRows = async (action: string, targetId?: string) =>
  (
    await h.conn.pool.query(
      `SELECT actor_id, target_id, data, host(ip) AS ip FROM audit_logs WHERE action = $1 ${targetId ? 'AND target_id = $2' : ''} ORDER BY created_at`,
      targetId ? [action, targetId] : [action],
    )
  ).rows;

beforeAll(async () => {
  h = await startHarness({ storage: true });
  owner = await login(h, 'admin');
  admin = await login(h, 'manager');
  member = await login(h, 'kang.dongwook');
  closedTs = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = 'IT 보안'`)).rows[0]
    .id;
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

describe('ADM-01 멤버 관리', () => {
  it('ADM-01 멤버 목록: 검색·역할·부서·마지막 접속·비활성 포함, 커서', async () => {
    const all = await admin.api('GET', '/admin/members?limit=200');
    expect(all.status).toBe(200);
    expect(all.body.items.length).toBe(12);
    const me = all.body.items.find((m: any) => m.email === 'manager@sae-a.test');
    expect(me).toMatchObject({ role: 'admin', active: true, department: '경영지원' });
    expect(me.lastSeenAt).not.toBeNull();
    expect(all.body.departments).toEqual(expect.arrayContaining(['IT', '영업', '경영지원']));
    const it_ = await admin.api('GET', `/admin/members?department=IT`);
    expect(it_.body.items.every((m: any) => m.department === 'IT')).toBe(true);
    const owners = await admin.api('GET', '/admin/members?role=owner');
    expect(owners.body.items.map((m: any) => m.email)).toEqual(['admin@sae-a.test']);
    const q = await admin.api('GET', `/admin/members?q=${encodeURIComponent('강동')}`);
    expect(q.body.items.map((m: any) => m.email)).toEqual(['kang.dongwook@sae-a.test']);
    // 커서: 5개씩 끝까지 = 전체
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await admin.api(
        'GET',
        `/admin/members?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      seen.push(...r.body.items.map((m: any) => m.id));
      cursor = r.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.body.items.map((m: any) => m.id));
    expect((await admin.api('GET', '/admin/members?cursor=bad')).status).toBe(400);
  });

  it('ADM-01 멤버는 관리 경로를 쓸 수 없다 (403)', async () => {
    for (const [m, u] of [
      ['GET', '/admin/members'],
      ['GET', '/admin/teamspaces'],
      ['GET', '/admin/workspace'],
      ['GET', '/admin/audit-logs'],
      ['GET', '/admin/audit-logs/export'],
    ] as const)
      expect((await member.api(m, u)).status, u).toBe(403);
    const target = await userId(h, 'oh.sungmin');
    expect((await member.api('PATCH', `/admin/members/${target}`, { active: false })).status).toBe(
      403,
    );
  });

  it('ADM-01 관리자 지정·해제는 소유자만, 자기 변경·소유자 보호', async () => {
    const target = await userId(h, 'oh.sungmin');
    // 관리자(manager)는 역할을 바꿀 수 없다
    expect((await admin.api('PATCH', `/admin/members/${target}`, { role: 'admin' })).status).toBe(
      403,
    );
    const up = await owner.api('PATCH', `/admin/members/${target}`, { role: 'admin' });
    expect(up.status).toBe(200);
    expect(up.body.member.role).toBe('admin');
    expect((await auditRows('member.role_changed', target)).at(-1).data).toMatchObject({
      from: 'member',
      to: 'admin',
    });
    // 관리자 비활성화는 소유자만
    expect((await admin.api('PATCH', `/admin/members/${target}`, { active: false })).status).toBe(
      403,
    );
    const down = await owner.api('PATCH', `/admin/members/${target}`, { role: 'member' });
    expect(down.body.member.role).toBe('member');
    // 자기 강등·비활성화
    expect(
      (await owner.api('PATCH', `/admin/members/${owner.userId}`, { role: 'member' })).body.error
        .code,
    ).toBe('ADMIN_SELF_CHANGE');
    expect(
      (await admin.api('PATCH', `/admin/members/${admin.userId}`, { active: false })).body.error
        .code,
    ).toBe('ADMIN_SELF_CHANGE');
    // 소유자는 비활성화·강등 불가 (마지막 소유자 보호)
    expect(
      (await admin.api('PATCH', `/admin/members/${owner.userId}`, { active: false })).body.error
        .code,
    ).toBe('WORKSPACE_LAST_OWNER');
    expect((await admin.api('PATCH', `/admin/members/${uuidv7()}`, { active: false })).status).toBe(
      404,
    );
  });

  it('ADM-01 비활성화: 즉시 세션·실시간·공동 편집 연결 종료, 검색·멘션·공유 대상 제외, 페이지 유지, 재활성화', async () => {
    const s = await login(h, 'seo.jihoo');
    const page = await s.api('POST', '/pages', { private: true, title: '서지후 개인 메모' });
    expect(page.status).toBe(201);
    const pid = page.body.page.id as string;
    const rt = await connectRt(h, s);
    await rt.waitFor((f) => f.t === 'ready');
    const d = await openDoc(h, s, pid);
    const started = Date.now();
    const r = await admin.api('PATCH', `/admin/members/${s.userId}`, { active: false });
    expect(r.status).toBe(200);
    expect(r.body.member).toMatchObject({ active: false });
    expect(r.body.member.deactivatedAt).not.toBeNull();
    expect(await rt.closed).toBe(4001);
    await until(() => !d.provider.isAuthenticated || d.closeReason !== null, 5_000, 'collab close');
    expect(Date.now() - started).toBeLessThan(5_000);
    d.destroy();
    // 토큰·Refresh·로그인 모두 거절
    expect((await s.api('GET', '/me')).status).toBe(401);
    expect(
      (
        await client(h, undefined, { cookie: s.refreshCookie, origin: ORIGIN })(
          'POST',
          '/auth/refresh',
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await client(h)('POST', '/auth/login', {
          email: 'seo.jihoo@sae-a.test',
          password: PASSWORD,
        })
      ).status,
    ).toBe(401);
    // 사용자 검색·멘션·공유·그룹 멤버 대상에서 빠진다
    expect(
      (await member.api('GET', `/users?q=${encodeURIComponent('서지후')}`)).body.items,
    ).toEqual([]);
    expect(
      (await member.api('GET', `/mentions/suggest?q=${encodeURIComponent('서지후')}`)).body.users,
    ).toEqual([]);
    const shared = await member.api('POST', '/pages', { private: true, title: '공유 시험' });
    expect(
      (
        await member.api('POST', `/pages/${shared.body.page.id}/grants`, {
          subjectType: 'user',
          subjectId: s.userId,
          role: 'view',
        })
      ).status,
    ).toBe(400);
    expect(
      (await admin.api('GET', '/groups')).body.items.find((g: any) => g.name === '생산관리')
        ?.memberCount,
    ).toBe(2);
    expect(await h.perms.userActive({ userId: s.userId, workspaceId: h.workspaceId })).toBe(false);
    // 페이지는 그대로
    expect(
      (await h.conn.pool.query('SELECT deleted_at FROM pages WHERE id = $1', [pid])).rows[0]
        .deleted_at,
    ).toBeNull();
    expect((await auditRows('member.deactivated', s.userId)).length).toBe(1);
    // 목록 필터
    const deact = await admin.api('GET', '/admin/members?status=deactivated');
    expect(deact.body.items.map((m: any) => m.id)).toEqual([s.userId]);
    expect(deact.body.items[0].privatePageCount).toBe(1);
    // 재활성화 → 다시 로그인
    const back = await admin.api('PATCH', `/admin/members/${s.userId}`, { active: true });
    expect(back.body.member.active).toBe(true);
    expect((await auditRows('member.reactivated', s.userId)).length).toBe(1);
    await login(h, 'seo.jihoo');
  });

  it('ADM-01 비활성 사용자의 개인 공간 페이지를 다른 사람에게 넘긴다 (감사 로그)', async () => {
    const from = await login(h, 'yoon.seoyeon');
    const root = await from.api('POST', '/pages', { private: true, title: '윤서연 인수인계' });
    const child = await from.api('POST', '/pages', {
      parentId: root.body.page.id,
      title: '윤서연 하위',
    });
    expect(child.status).toBe(201);
    const to = await login(h, 'choi.jiwon');
    // 활성 사용자는 넘길 수 없다
    expect(
      (
        await admin.api('POST', `/admin/members/${from.userId}/transfer-private`, {
          toUserId: to.userId,
        })
      ).body.error.code,
    ).toBe('MEMBER_NOT_DEACTIVATED');
    await admin.api('PATCH', `/admin/members/${from.userId}`, { active: false });
    const rt = await connectRt(h, to);
    await rt.waitFor((f) => f.t === 'ready');
    const r = await admin.api('POST', `/admin/members/${from.userId}/transfer-private`, {
      toUserId: to.userId,
    });
    expect(r.status).toBe(200);
    expect(r.body.rootPageIds).toEqual([root.body.page.id]);
    expect(r.body.pageCount).toBe(2);
    await rt.waitFor((f) => f.type === 'page.access_changed');
    rt.close();
    const tree = await to.api('GET', '/private/tree');
    expect(tree.body.items.map((i: any) => i.title)).toContain('윤서연 인수인계');
    expect((await to.api('GET', `/pages/${child.body.page.id}`)).status).toBe(200);
    // 관리자 자신은 여전히 개인 공간 내용을 볼 수 없다
    expect((await admin.api('GET', `/pages/${root.body.page.id}`)).status).toBe(404);
    const a = await auditRows('member.private_transferred', from.userId);
    expect(a.at(-1).data).toMatchObject({ toUserId: to.userId, pageCount: 2 });
    expect(a.at(-1).actor_id).toBe(admin.userId);
    // 대상이 활성 멤버가 아니면 400
    expect(
      (
        await admin.api('POST', `/admin/members/${from.userId}/transfer-private`, {
          toUserId: from.userId,
        })
      ).status,
    ).toBe(400);
    await admin.api('PATCH', `/admin/members/${from.userId}`, { active: true });
  });

  it('ADM-01 소유권 이전은 소유자만, 이전 후 역할이 바뀐다', async () => {
    expect(
      (await admin.api('POST', '/admin/ownership-transfer', { toUserId: admin.userId })).status,
    ).toBe(403);
    const r = await owner.api('POST', '/admin/ownership-transfer', { toUserId: admin.userId });
    expect(r.status).toBe(200);
    expect(r.body.from.role).toBe('admin');
    expect(r.body.to.role).toBe('owner');
    expect((await auditRows('workspace.ownership_transferred', admin.userId)).length).toBe(1);
    // 되돌린다
    const back = await admin.api('POST', '/admin/ownership-transfer', { toUserId: owner.userId });
    expect(back.status).toBe(200);
    expect(back.body.to.role).toBe('owner');
  });
});

describe('ADM-02 팀스페이스 관리', () => {
  it('ADM-02 관리자는 비공개 포함 모든 팀스페이스(이름·소유자·멤버 수)를 본다', async () => {
    const r = await admin.api('GET', '/admin/teamspaces');
    expect(r.status).toBe(200);
    const it_ = r.body.items.find((t: any) => t.name === 'IT 보안');
    expect(it_).toMatchObject({ visibility: 'closed', isMember: false });
    expect(it_.owners.map((o: any) => o.name)).toEqual(['임준호']);
    expect(it_.memberCount).toBeGreaterThanOrEqual(3);
    expect(it_.description).toBeUndefined();
    const page = await admin.api('GET', '/admin/teamspaces?limit=2');
    expect(page.body.items.length).toBe(2);
    expect(page.body.nextCursor).not.toBeNull();
  });

  it('ADM-02 비공개 내용을 보려면 자기를 멤버로 추가해야 하고 감사 로그에 남는다 (D-ADM01)', async () => {
    const secret = await pageId(h, '보안 정책');
    expect((await admin.api('GET', `/pages/${secret}`)).status).toBe(404);
    const j = await admin.api('POST', `/admin/teamspaces/${closedTs}/join-as-admin`);
    expect(j.status).toBe(200);
    expect(j.body.teamspace.isMember).toBe(true);
    expect((await admin.api('GET', `/pages/${secret}`)).status).toBe(200);
    const a = await auditRows('teamspace.admin_joined', closedTs);
    expect(a.at(-1).actor_id).toBe(admin.userId);
    // 나가면 다시 못 본다
    expect((await admin.api('POST', `/teamspaces/${closedTs}/leave`)).status).toBe(200);
    expect((await admin.api('GET', `/pages/${secret}`)).status).toBe(404);
  });

  it('ADM-02 소유자 지정·보관·삭제 (감사 로그)', async () => {
    const t = await member.api('POST', '/teamspaces', { name: '관리 시험', visibility: 'closed' });
    expect(t.status).toBe(201);
    const id = t.body.teamspace.id as string;
    const newOwner = await userId(h, 'kwon.nari');
    const p = await admin.api('PATCH', `/admin/teamspaces/${id}`, {
      ownerUserId: newOwner,
      archived: true,
    });
    expect(p.status).toBe(200);
    expect(p.body.teamspace.owners.map((o: any) => o.id).sort()).toEqual(
      [member.userId, newOwner].sort(),
    );
    expect(p.body.teamspace.archivedAt).not.toBeNull();
    expect((await auditRows('teamspace.owner_assigned', id)).length).toBe(1);
    expect((await auditRows('teamspace.archived', id)).length).toBe(1);
    const archivedOnly = await admin.api('GET', '/admin/teamspaces?archived=archived');
    expect(archivedOnly.body.items.map((x: any) => x.id)).toContain(id);
    expect((await admin.api('DELETE', `/admin/teamspaces/${id}`)).status).toBe(200);
    expect((await auditRows('teamspace.deleted', id)).length).toBe(1);
    expect((await admin.api('PATCH', `/admin/teamspaces/${id}`, { archived: false })).status).toBe(
      404,
    );
  });
});

describe('ADM-03 워크스페이스 설정', () => {
  it('ADM-03 설정 조회·변경, 범위 검사, 감사 로그(바뀐 값만)', async () => {
    const g = await admin.api('GET', '/admin/workspace');
    expect(g.status).toBe(200);
    expect(g.body.settings).toEqual({
      teamspaceCreation: 'all',
      maxFileMb: 100,
      trashDays: 30,
      reviewMonths: 6,
      emailDefault: true,
    });
    expect(
      (await admin.api('PATCH', '/admin/workspace', { settings: { trashDays: 5 } })).status,
    ).toBe(400);
    expect(
      (await admin.api('PATCH', '/admin/workspace', { settings: { trashDays: 91 } })).status,
    ).toBe(400);
    const p = await admin.api('PATCH', '/admin/workspace', {
      name: '세아상역 본사',
      settings: { trashDays: 14, reviewMonths: 12, maxFileMb: 50, emailDefault: false },
    });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({
      name: '세아상역 본사',
      settings: { trashDays: 14, reviewMonths: 12, maxFileMb: 50, emailDefault: false },
    });
    const a = (await auditRows('workspace.settings_changed')).at(-1);
    expect(a.data.before).toEqual({
      trashDays: 30,
      reviewMonths: 6,
      maxFileMb: 100,
      emailDefault: true,
      name: '세아상역',
    });
    expect(a.data.after).toMatchObject({ trashDays: 14, name: '세아상역 본사' });
    // 다른 기능이 실제로 따른다: 부트스트랩·파일 상한
    const b = await member.api('GET', '/bootstrap');
    expect(b.body.workspace.settings.trashDays).toBe(14);
    const pid = await pageId(h, '내 메모');
    const big = await owner.api('POST', '/files/uploads', {
      pageId: pid,
      name: 'big.bin',
      size: 60 * 1024 * 1024,
      mime: 'application/octet-stream',
    });
    expect(big.body.error?.code).toBe('FILE_TOO_LARGE');
    await admin.api('PATCH', '/admin/workspace', {
      name: '세아상역',
      settings: { trashDays: 30, reviewMonths: 6, maxFileMb: 100, emailDefault: true },
    });
  });

  it('ADM-03 · WS-02 팀스페이스 생성 권한 "관리자만"이면 멤버는 만들 수 없다', async () => {
    await admin.api('PATCH', '/admin/workspace', { settings: { teamspaceCreation: 'admins' } });
    expect(
      (await member.api('POST', '/teamspaces', { name: '멤버 생성 시험', visibility: 'open' }))
        .status,
    ).toBe(403);
    expect(
      (await admin.api('POST', '/teamspaces', { name: '관리자 생성 시험', visibility: 'open' }))
        .status,
    ).toBe(201);
    await admin.api('PATCH', '/admin/workspace', { settings: { teamspaceCreation: 'all' } });
    expect(
      (await member.api('POST', '/teamspaces', { name: '멤버 생성 시험', visibility: 'open' }))
        .status,
    ).toBe(201);
  });

  it('ADM-03 로고 업로드 → 서명 URL(부트스트랩 포함), 형식 검사, 삭제', async () => {
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    expect(
      (
        await admin.api('PUT', '/admin/workspace/logo', 'not an image', {
          'content-type': 'image/png',
        })
      ).status,
    ).toBe(415);
    const r = await admin.api('PUT', '/admin/workspace/logo', png, { 'content-type': 'image/png' });
    expect(r.status).toBe(200);
    expect(r.body.logoUrl).toMatch(/\/api\/v1\/workspaces\/[0-9a-f-]+\/logo\?v=/);
    const raw = await client(h)('GET', r.body.logoUrl.replace(/^\/api\/v1/, ''));
    expect(raw.status).toBe(302);
    const img = await fetch(String(raw.headers.location));
    expect((await sharp(Buffer.from(await img.arrayBuffer())).metadata()).width).toBe(256);
    // 서명이 틀리면 404
    expect(
      (
        await client(h)(
          'GET',
          r.body.logoUrl.replace(/^\/api\/v1/, '').replace(/sig=[^&]+/, 'sig=x'),
        )
      ).status,
    ).toBe(404);
    expect((await member.api('GET', '/bootstrap')).body.workspace.logoUrl).toMatch(/logo\?v=/);
    // 로그인 화면(인증 전)에도 이름·로고
    const cfg = await client(h)('GET', '/auth/config');
    expect(cfg.body.workspace).toMatchObject({ name: '세아상역' });
    expect(cfg.body.workspace.logoUrl).toMatch(/\/workspaces\/[0-9a-f-]+\/logo\?v=/);
    const del = await admin.api('DELETE', '/admin/workspace/logo');
    expect(del.body.logoUrl).toBeNull();
    expect((await client(h)('GET', r.body.logoUrl.replace(/^\/api\/v1/, ''))).status).toBe(404);
    expect((await auditRows('workspace.logo_changed')).length).toBe(2);
  });
});

describe('ADM-04 감사 로그', () => {
  it('ADM-04 기간·행위자·종류로 조회, 커서, 수정·삭제 경로 없음', async () => {
    const all = await admin.api('GET', '/admin/audit-logs?limit=200');
    expect(all.status).toBe(200);
    expect(all.body.items.length).toBeGreaterThan(5);
    const times = all.body.items.map((i: any) => i.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    const byAction = await admin.api('GET', '/admin/audit-logs?action=member.role_changed');
    expect(byAction.body.items.length).toBeGreaterThanOrEqual(2);
    expect(byAction.body.items.every((i: any) => i.action === 'member.role_changed')).toBe(true);
    expect(byAction.body.items[0].actor.id).toBe(owner.userId);
    const prefix = await admin.api('GET', '/admin/audit-logs?action=teamspace.');
    expect(prefix.body.items.every((i: any) => i.action.startsWith('teamspace.'))).toBe(true);
    const byActor = await admin.api(`GET`, `/admin/audit-logs?actorId=${owner.userId}`);
    expect(byActor.body.items.every((i: any) => i.actor?.id === owner.userId)).toBe(true);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      (await admin.api('GET', `/admin/audit-logs?from=${encodeURIComponent(future)}`)).body.items,
    ).toEqual([]);
    const past = new Date(Date.now() - 3_600_000).toISOString();
    expect(
      (await admin.api('GET', `/admin/audit-logs?to=${encodeURIComponent(past)}`)).body.items,
    ).toEqual([]);
    // 커서
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await admin.api(
        'GET',
        `/admin/audit-logs?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      seen.push(...r.body.items.map((i: any) => i.id));
      cursor = r.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.body.items.map((i: any) => i.id));
    // 수정·삭제 API 없음 + DB도 막는다
    const any = all.body.items[0].id;
    expect((await owner.api('DELETE', `/admin/audit-logs/${any}`)).status).toBe(404);
    expect((await owner.api('PATCH', `/admin/audit-logs/${any}`, {})).status).toBe(404);
    await expect(
      h.conn.pool.query(`UPDATE audit_logs SET action = 'x' WHERE id = $1`, [any]),
    ).rejects.toThrow(/수정할 수 없습니다/);
  });

  it('ADM-04 CSV 내보내기: UTF-8 BOM, 수식 주입 방지', async () => {
    await h.conn.pool.query(
      `INSERT INTO audit_logs (id, workspace_id, actor_id, action, target_type, data) VALUES ($1, $2, $3, '=HYPERLINK("x")', '+cmd', '{}')`,
      [uuidv7(), h.workspaceId, owner.userId],
    );
    const r = await admin.api('GET', '/admin/audit-logs/export');
    expect(r.status).toBe(200);
    expect(String(r.headers['content-type'])).toMatch(/text\/csv; charset=utf-8/);
    expect(String(r.headers['content-disposition'])).toMatch(/attachment; filename="audit-log-/);
    const text = r.body as string;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(text).toContain(`"'+cmd"`);
    expect(text).not.toMatch(/,"=/);
    expect(text).not.toContain('requestId');
    const filtered = await admin.api('GET', '/admin/audit-logs/export?action=member.deactivated');
    const lines = (filtered.body as string).trim().split('\r\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.slice(1).every((l) => l.includes('"member.deactivated"'))).toBe(true);
    expect(csvCell('-1+2')).toBe(`"'-1+2"`);
    expect(csvCell('@SUM')).toBe(`"'@SUM"`);
    expect(csvCell('\tx')).toBe(`"'\tx"`);
    expect(csvCell('정상')).toBe('"정상"');
  });

  it('ADM-04 기록 항목: 역할 변경·비활성화·팀스페이스 생성·삭제·멤버 변경·관리자 참여·설정 변경·권한', async () => {
    const { rows } = await h.conn.pool.query<{ action: string }>(
      'SELECT DISTINCT action FROM audit_logs',
    );
    const actions = rows.map((r) => r.action);
    for (const a of [
      'member.role_changed',
      'member.deactivated',
      'member.reactivated',
      'member.private_transferred',
      'teamspace.created',
      'teamspace.deleted',
      'teamspace.owner_assigned',
      'teamspace.admin_joined',
      'teamspace.left',
      'workspace.settings_changed',
      'workspace.ownership_transferred',
    ])
      expect(actions, a).toContain(a);
  });
});

describe('ADM-05 전송 보안 · 남용 방지', () => {
  it('UX-08 · QA B4 X-Forwarded-Prefix만 붙은 요청(경로 접두사 없음)도 서명 URL·스토리지 302가 base path 아래로', async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#000000' },
    })
      .png()
      .toBuffer();
    const fwd = { 'x-forwarded-prefix': '/code/ports/5280/' };
    const put = await admin.api('PUT', '/admin/workspace/logo', png, {
      'content-type': 'image/png',
      ...fwd,
    });
    expect(put.body.logoUrl).toMatch(/^\/code\/ports\/5280\/api\/v1\/workspaces\//);
    const f = h.app.getHttpAdapter().getInstance();
    const raw = await f.inject({
      method: 'GET',
      url: put.body.logoUrl.replace('/code/ports/5280', ''),
      headers: fwd,
    });
    expect(raw.statusCode).toBe(302);
    expect(String(raw.headers.location)).toMatch(/^\/code\/ports\/5280\/s3\//);
    // 파일 업로드 PUT URL도
    const pid = await pageId(h, '내 메모');
    const up = await owner.api(
      'POST',
      '/files/uploads',
      { pageId: pid, name: 'a.txt', size: 1, mime: 'text/plain' },
      fwd,
    );
    expect(up.body.upload.url).toMatch(/^\/code\/ports\/5280\/s3\//);
    // 루프백이 아니고 LIBRO_TRUST_PROXY도 없으면 헤더를 믿지 않는다
    const remote = await f.inject({
      method: 'GET',
      url: put.body.logoUrl.replace('/code/ports/5280', ''),
      headers: fwd,
      remoteAddress: '203.0.113.5',
    });
    expect(String(remote.headers.location)).not.toMatch(/^\/code\//);
    // 허용 목록에 없는 접두사는 무시
    const bad = await admin.api('GET', '/admin/workspace', undefined, {
      'x-forwarded-prefix': '/evil/',
    });
    expect(bad.body.logoUrl).toMatch(/^\/api\/v1\//);
    await admin.api('DELETE', '/admin/workspace/logo');
  });

  it('ADM-05 보안 헤더: CSP(default-src none, frame-ancestors none), nosniff, http에는 HSTS 없음', async () => {
    const r = await client(h)('GET', '/healthz');
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['strict-transport-security']).toBeUndefined();
  });

  it('ADM-05 LIBRO_TRUST_PROXY: 믿는 프록시의 X-Forwarded-Proto=https면 HSTS, X-Forwarded-For가 감사 로그 IP', async () => {
    const app = await createApiApp({
      config: { ...h.config, LIBRO_TRUST_PROXY: 1 },
      connections: h.conn,
      version: 'test',
      logger: createLogger('api', 'silent'),
    });
    await app.init();
    const f = app.getHttpAdapter().getInstance();
    await f.ready();
    try {
      const https = await f.inject({
        method: 'GET',
        url: '/api/v1/healthz',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(https.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      const p = await f.inject({
        method: 'PATCH',
        url: '/api/v1/admin/workspace',
        headers: {
          authorization: `Bearer ${admin.token}`,
          'x-forwarded-for': '203.0.113.7',
        },
        payload: { settings: { reviewMonths: 7 } },
      });
      expect(p.statusCode).toBe(200);
      expect((await auditRows('workspace.settings_changed')).at(-1).ip).toBe('203.0.113.7');
    } finally {
      await app.close();
    }
    // 기본(신뢰 안 함)에서는 X-Forwarded-For를 무시한다
    await admin.api(
      'PATCH',
      '/admin/workspace',
      { settings: { reviewMonths: 6 } },
      { 'x-forwarded-for': '203.0.113.9' },
    );
    expect((await auditRows('workspace.settings_changed')).at(-1).ip).not.toBe('203.0.113.9');
  });

  it('ADM-05 Refresh 쿠키 HttpOnly·SameSite=Lax, 다른 출처의 로그인·갱신은 403 (CSRF)', async () => {
    const r = await client(h)('POST', '/auth/login', {
      email: 'park.minsu@sae-a.test',
      password: PASSWORD,
    });
    const c = r.cookies.find((x) => x.name === 'libro_rt')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(
      (
        await client(h, undefined, { origin: 'https://evil.example' })('POST', '/auth/login', {
          email: 'park.minsu@sae-a.test',
          password: PASSWORD,
        })
      ).status,
    ).toBe(403);
    expect(
      (await client(h, undefined, { origin: 'https://evil.example' })('POST', '/auth/refresh'))
        .status,
    ).toBe(403);
  });

  it('ADM-05 공동 편집 연결 수는 사용자당 50 (Redis 합계, 다른 인스턴스 연결 포함)', async () => {
    const s = await login(h, 'lim.junho');
    const pid = await pageId(h, '보안 정책');
    const key = collabConnKey(s.userId);
    // 다른 인스턴스가 이미 50개를 연 상태
    const exp = Date.now() + 60_000;
    const args: Array<string | number> = [];
    for (let i = 0; i < 50; i++) args.push(exp, `other-instance:sock${i}:page:x`);
    await h.conn.redis.zadd(key, ...args);
    const d = await openDoc(h, s, pid, { waitSync: false });
    await until(() => d.authFailed !== null, 5_000, 'auth fail');
    expect(d.authFailed).toBe('too-many-connections');
    d.destroy();
    // 만료된 기록은 세지 않는다 (죽은 인스턴스)
    await h.conn.redis.del(key);
    for (let i = 0; i < 50; i++) args[i * 2] = Date.now() - 1;
    await h.conn.redis.zadd(key, ...args);
    const ok = await openDoc(h, s, pid);
    expect(ok.authFailed).toBeNull();
    expect(await h.conn.redis.zcard(key)).toBe(1);
    ok.destroy();
    await until(async () => (await h.conn.redis.zcard(key)) === 0, 5_000, 'release');
  });
});
