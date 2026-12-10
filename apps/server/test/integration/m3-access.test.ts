import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  connectRt,
  login,
  pageId,
  startHarness,
  userId,
  type Harness,
  type Session,
} from './harness.js';

let h: Harness;
let ws: string;
let manager: Session; // 관리자
let park: Session; // 생산관리 소유자
let choi: Session; // 생산관리 멤버 (edit)
let kang: Session; // 생산관리 공개 비멤버 (view), IT 보안 비멤버
let lim: Session; // IT 보안 소유자
let worker: ReturnType<typeof createJobRunner>;
let manual: string; // 품질 관리 매뉴얼
let defects: string; // 불량 유형 (매뉴얼 하위)

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
  [manager, park, choi, kang, lim] = (await Promise.all(
    ['manager', 'park.minsu', 'choi.jiwon', 'kang.dongwook', 'lim.junho'].map((u) => login(h, u)),
  )) as Session[] as [Session, Session, Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
  manual = await pageId(h, '품질 관리 매뉴얼');
  defects = await pageId(h, '불량 유형');
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

const runJobs = () => worker.runner.runBatch(100);
const notes = async (uid: string, type: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at DESC',
      [uid, type],
    )
  ).rows;
const auditOf = async (action: string) =>
  (
    await h.conn.pool.query(
      'SELECT * FROM audit_logs WHERE workspace_id = $1 AND action = $2 ORDER BY created_at DESC',
      [ws, action],
    )
  ).rows;
const actions = async (s: Session, pid: string) => {
  const r = await s.api('GET', `/pages/${pid}`);
  return r.status === 200
    ? (r.body.meta?.allowedActions ?? r.body.allowedActions ?? r.body.page?.allowedActions)
    : r.status;
};

describe('WS-04 그룹', () => {
  it('WS-04 관리자만 만들고 이름이 겹치면 409, 멤버 목록은 누구나', async () => {
    expect((await park.api('POST', '/groups', { name: '품질 TF', userIds: [] })).status).toBe(403);
    const r = await manager.api('POST', '/groups', { name: '품질 TF', userIds: [choi.userId] });
    expect(r.status).toBe(201);
    expect(r.body.memberCount).toBe(1);
    expect(r.body.members.map((m: { id: string }) => m.id)).toEqual([choi.userId]);
    expect(
      (await manager.api('POST', '/groups', { name: '품질 TF', userIds: [] })).body.error.code,
    ).toBe('GROUP_NAME_TAKEN');
    expect((await manager.api('POST', '/groups', { name: 'x', userIds: [uuidv7()] })).status).toBe(
      400,
    );
    const list = await kang.api('GET', '/groups?q=품질');
    expect(list.status).toBe(200);
    expect(list.body.items.map((g: { name: string }) => g.name)).toContain('품질 TF');
    expect((await kang.api('GET', `/groups/${r.body.id}`)).status).toBe(200);
    expect((await kang.api('GET', `/groups/${uuidv7()}`)).status).toBe(404);
    expect((await auditOf('group.created')).length).toBeGreaterThanOrEqual(1);
  });

  it('WS-04 그룹 멤버 변경이 페이지 권한에 즉시 반영된다', async () => {
    const g = await manager.api('POST', '/groups', { name: '검수 담당', userIds: [] });
    const add = await park.api('POST', `/pages/${manual}/grants`, {
      subjectType: 'group',
      subjectId: g.body.id,
      role: 'edit',
    });
    expect(add.status).toBe(200);
    expect(await actions(kang, manual)).not.toContain('page.edit');
    expect(
      (await manager.api('POST', `/groups/${g.body.id}/members`, { userIds: [kang.userId] }))
        .status,
    ).toBe(201);
    expect(await actions(kang, manual)).toContain('page.edit');
    expect(
      (await manager.api('DELETE', `/groups/${g.body.id}/members`, { userIds: [kang.userId] }))
        .status,
    ).toBe(200);
    expect(await actions(kang, manual)).not.toContain('page.edit');
    // 그룹 삭제는 부여도 지운다
    expect(
      (await manager.api('PATCH', `/groups/${g.body.id}`, { name: '검수 담당2' })).status,
    ).toBe(200);
    expect((await manager.api('DELETE', `/groups/${g.body.id}`)).status).toBe(200);
    const left = await h.conn.pool.query('SELECT 1 FROM page_grants WHERE subject_id = $1', [
      g.body.id,
    ]);
    expect(left.rowCount).toBe(0);
  });
});

describe('PERM-01·02 접근 목록과 부여', () => {
  it('PERM-01 유효 권한을 출처와 함께 보여 준다 (팀스페이스 기본·소유자·상위 부여)', async () => {
    const r = await choi.api('GET', `/pages/${defects}/access`);
    expect(r.status).toBe(200);
    expect(r.body.inherit).toBe(true);
    expect(r.body.myRole).toBe('edit');
    expect(r.body.canShare).toBe(false);
    const types = r.body.entries.map((e: { source: { type: string } }) => e.source.type);
    expect(types).toEqual(
      expect.arrayContaining(['teamspace_member', 'teamspace_nonmember', 'teamspace_owner']),
    );
    // 상위에 부여하면 하위에 inherited로 보인다
    const g = await park.api('POST', `/pages/${manual}/grants`, {
      subjectType: 'user',
      subjectId: lim.userId,
      role: 'comment',
    });
    expect(g.status).toBe(200);
    expect(typeof g.body.seq).toBe('number');
    const child = await choi.api('GET', `/pages/${defects}/access`);
    const inh = child.body.entries.find(
      (e: { subject: { id: string } }) => e.subject.id === lim.userId,
    );
    expect(inh).toMatchObject({
      role: 'comment',
      source: { type: 'inherited', pageId: manual, pageTitle: '품질 관리 매뉴얼' },
    });
  });

  it('PERM-02 full만 공유할 수 있고(403), 사용자에게 처음 부여하면 shared 알림, 감사 로그', async () => {
    expect(
      (
        await choi.api('POST', `/pages/${manual}/grants`, {
          subjectType: 'user',
          subjectId: kang.userId,
          role: 'edit',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await park.api('POST', `/pages/${manual}/grants`, {
          subjectType: 'user',
          subjectId: uuidv7(),
          role: 'edit',
        })
      ).status,
    ).toBe(400);
    expect(
      (await park.api('POST', `/pages/${manual}/grants`, { subjectType: 'user', role: 'edit' }))
        .status,
    ).toBe(400);
    const rt = await connectRt(h, choi);
    const r = await park.api('POST', `/pages/${manual}/grants`, {
      subjectType: 'user',
      subjectId: kang.userId,
      role: 'edit',
    });
    expect(r.status).toBe(200);
    await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'page.access_changed' && f.data.pageIds.includes(manual),
    );
    rt.close();
    await runJobs();
    const n = await notes(kang.userId, 'shared');
    expect(n[0]).toMatchObject({ page_id: manual, actor_ids: [park.userId] });
    // 역할 변경·삭제
    const entry = r.body.access.entries.find(
      (e: { subject: { id: string }; source: { type: string } }) =>
        e.subject.id === kang.userId && e.source.type === 'direct',
    );
    const grantId = entry.source.grantId;
    expect(
      (await park.api('PATCH', `/pages/${manual}/grants/${grantId}`, { role: 'comment' })).status,
    ).toBe(200);
    expect(
      (await park.api('PATCH', `/pages/${manual}/grants/${uuidv7()}`, { role: 'comment' })).status,
    ).toBe(404);
    expect((await park.api('DELETE', `/pages/${manual}/grants/${grantId}`)).status).toBe(200);
    expect((await auditOf('page.grant_added')).length).toBeGreaterThanOrEqual(1);
    expect((await auditOf('page.grant_changed')).length).toBe(1);
    expect((await auditOf('page.grant_removed')).length).toBe(1);
  });

  it('PERM-06 볼 수 없는 페이지의 접근 목록은 없는 페이지와 같은 404', async () => {
    const hidden = await pageId(h, '사고 대응 절차');
    const a = await kang.api('GET', `/pages/${hidden}/access`);
    const b = await kang.api('GET', `/pages/${uuidv7()}/access`);
    expect(a.status).toBe(404);
    expect(a.body).toEqual(b.body);
  });
});

describe('PERM-03 상속 끄기·켜기', () => {
  it('PERM-03 끄면 현재 유효 부여를 복사하고 끈 사람 full을 남긴다, 켤 때 미리 보기', async () => {
    const before = await park.api('GET', `/pages/${defects}/inherit-preview?inherit=false`);
    expect(before.status).toBe(200);
    expect(before.body.copiedGrants).toBeGreaterThan(0);
    expect((await choi.api('PUT', `/pages/${defects}/inherit`, { inherit: false })).status).toBe(
      403,
    );
    const r = await park.api('PUT', `/pages/${defects}/inherit`, { inherit: false });
    expect(r.status).toBe(200);
    expect(r.body.access.inherit).toBe(false);
    expect(r.body.access.boundaryPageId).toBe(defects);
    const direct = r.body.access.entries.filter(
      (e: { source: { type: string } }) => e.source.type === 'direct',
    );
    expect(
      direct.find((e: { subject: { id: string } }) => e.subject.id === park.userId),
    ).toMatchObject({ role: 'full' });
    expect(
      direct.every((e: { source: { copiedFromInherit: boolean } }) => e.source.copiedFromInherit),
    ).toBe(true);
    // 복사로 유지되므로 kang(공개 비멤버 view)·choi(edit)는 그대로
    expect(await actions(kang, defects)).toContain('page.read');
    expect(await actions(choi, defects)).toContain('page.edit');
    // 워크스페이스 부여를 지우면 kang은 못 본다 (경계)
    const wsGrant = direct.find(
      (e: { subject: { type: string } }) => e.subject.type === 'workspace',
    );
    expect(
      (await park.api('DELETE', `/pages/${defects}/grants/${wsGrant.source.grantId}`)).status,
    ).toBe(200);
    expect((await kang.api('GET', `/pages/${defects}`)).status).toBe(404);
    const prev = await park.api('GET', `/pages/${defects}/inherit-preview?inherit=true`);
    expect(prev.body.gainedViewers).toBeGreaterThan(0);
    const on = await park.api('PUT', `/pages/${defects}/inherit`, { inherit: true });
    expect(on.body.access.inherit).toBe(true);
    expect((await kang.api('GET', `/pages/${defects}`)).status).toBe(200);
    expect((await auditOf('page.inherit_changed')).length).toBe(2);
  });
});

describe('PERM-05 접근 요청', () => {
  it('PERM-05 있든 없든 같은 202, 24시간 한 번, full 보유자에게 알림, 승인하면 볼 수 있다', async () => {
    const hidden = await pageId(h, '사고 대응 절차');
    const a = await kang.api('POST', '/access-requests', {
      pageId: hidden,
      reason: '사고 보고 확인',
    });
    const b = await kang.api('POST', '/access-requests', { pageId: uuidv7() });
    const c = await kang.api('POST', '/access-requests', { pageId: hidden });
    expect([a.status, b.status, c.status]).toEqual([202, 202, 202]);
    expect(a.body).toEqual(b.body);
    const rows = (
      await h.conn.pool.query('SELECT * FROM access_requests WHERE page_id = $1', [hidden])
    ).rows;
    expect(rows).toHaveLength(1);
    await runJobs();
    const n = await notes(lim.userId, 'access_request');
    expect(n[0]).toMatchObject({ page_id: hidden, actor_ids: [kang.userId] });
    const reqId = n[0].data.requestId;
    expect(reqId).toBe(rows[0].id);
    // 남(볼 수 없는 사람)은 결정 못 한다 → 404
    expect(
      (await park.api('POST', `/access-requests/${reqId}/approve`, { role: 'view' })).status,
    ).toBe(404);
    const ok = await lim.api('POST', `/access-requests/${reqId}/approve`, { role: 'view' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', decidedRole: 'view' });
    expect((await kang.api('GET', `/pages/${hidden}`)).status).toBe(200);
    expect((await lim.api('POST', `/access-requests/${reqId}/deny`)).body.error.code).toBe(
      'ACCESS_REQUEST_DECIDED',
    );
    await runJobs();
    expect((await notes(kang.userId, 'access_decided'))[0].data).toMatchObject({
      decision: 'approved',
      role: 'view',
    });
    expect((await auditOf('access_request.approved')).length).toBe(1);
  });

  it('PERM-05 거절하면 요청한 사람에게 결과 알림 (볼 수 없어도)', async () => {
    const hidden = await pageId(h, '계정 관리');
    const oh = await login(h, 'oh.sungmin');
    const ohId = await userId(h, 'oh.sungmin');
    expect((await oh.api('POST', '/access-requests', { pageId: hidden })).status).toBe(202);
    await runJobs();
    const n = await notes(lim.userId, 'access_request');
    const req = n.find((x) => x.page_id === hidden);
    expect((await lim.api('POST', `/access-requests/${req.data.requestId}/deny`)).body.status).toBe(
      'denied',
    );
    await runJobs();
    expect((await notes(ohId, 'access_decided'))[0].data).toMatchObject({ decision: 'denied' });
    expect((await oh.api('GET', `/pages/${hidden}`)).status).toBe(404);
  });
});
