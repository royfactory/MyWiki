import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PageActivityResponse } from '@libro/shared';
import { snapshotPage } from '../../src/modules/versions/snapshot.js';
import {
  clearRateLimits,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

// VRF-01 페이지 활동 기록: GET /pages/:id/activity (page.read), 원천 audit_logs (같은 트랜잭션에서 남긴다)

let h: Harness;
let ws: string;
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let admin: Session; // 경영지원 소유자
let kang: Session; // 영업 (경영지원 공개 비멤버 view)
let prodTs: string;
let mgmtTs: string;

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  [park, choi, admin, kang] = (await Promise.all(
    ['park.minsu', 'choi.jiwon', 'admin', 'kang.dongwook'].map((u) => login(h, u)),
  )) as [Session, Session, Session, Session];
  const ts = async (name: string) =>
    (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = $1`, [name])).rows[0].id;
  prodTs = await ts('생산관리');
  mgmtTs = await ts('경영지원');
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const activity = async (s: Session, pid: string, q = '') => {
  const r = await s.api('GET', `/pages/${pid}/activity${q}`);
  expect(r.status).toBe(200);
  return PageActivityResponse.parse(r.body);
};
const ok = (r: { status: number; body: any }) => {
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r;
};

describe('VRF-01 페이지 활동 기록', () => {
  it('VRF-01 잠금·검증·공유·상속·이동·버전 복원·휴지통·복원이 최신순으로 쌓이고, 감사 내부 값은 내보내지 않는다', async () => {
    const parent = await pageId(h, '주간 회의록');
    const created = ok(
      await park.api('POST', '/pages', { teamspaceId: prodTs, title: '활동 기록 대상' }),
    );
    const pid = created.body.page.id as string;
    ok(await park.api('PATCH', `/pages/${pid}`, { locked: true }));
    ok(await park.api('PATCH', `/pages/${pid}`, { locked: false }));
    ok(await park.api('PUT', `/pages/${pid}/verification`, { expiresInMonths: 3 }));
    ok(await park.api('DELETE', `/pages/${pid}/verification`));
    ok(
      await park.api('POST', `/pages/${pid}/grants`, {
        subjectType: 'user',
        subjectId: kang.userId,
        role: 'view',
      }),
    );
    const grantId = (
      await h.conn.pool.query(`SELECT id FROM page_grants WHERE page_id = $1 AND subject_id = $2`, [
        pid,
        kang.userId,
      ])
    ).rows[0].id;
    ok(await park.api('PATCH', `/pages/${pid}/grants/${grantId}`, { role: 'comment' }));
    ok(await park.api('DELETE', `/pages/${pid}/grants/${grantId}`));
    ok(await park.api('PUT', `/pages/${pid}/inherit`, { inherit: false }));
    ok(await park.api('PUT', `/pages/${pid}/inherit`, { inherit: true }));
    ok(await park.api('POST', `/pages/${pid}/move`, { parentId: parent }));
    const versionId = await snapshotPage(h.conn.db, ws, pid, 'idle', [park.userId]);
    expect(versionId).toBeTruthy();
    ok(await park.api('POST', `/versions/${versionId}/restore`));
    ok(await park.api('DELETE', `/pages/${pid}`));
    ok(await park.api('POST', `/trash/${pid}/restore`));

    const all = await activity(choi, pid, '?limit=50');
    expect(all.items.map((i) => i.action)).toEqual([
      'page.restored',
      'page.trashed',
      'page.version_restored',
      'page.moved',
      'page.inherit_changed',
      'page.inherit_changed',
      'page.grant_removed',
      'page.grant_changed',
      'page.grant_added',
      'page.unverified',
      'page.verified',
      'page.unlocked',
      'page.locked',
    ]);
    expect(all.items.every((i) => i.actor?.id === park.userId)).toBe(true);
    const by = (a: string) => all.items.filter((i) => i.action === a);
    expect(by('page.verified')[0]!.data).toEqual({ months: 3 });
    expect(by('page.grant_added')[0]!.data).toEqual({
      role: 'view',
      subject: { type: 'user', id: kang.userId, name: '강동욱' },
    });
    expect(by('page.grant_changed')[0]!.data).toMatchObject({ role: 'comment', fromRole: 'view' });
    expect(by('page.grant_removed')[0]!.data).toMatchObject({ role: 'comment' });
    expect(by('page.inherit_changed').map((i) => i.data.inherit)).toEqual([true, false]);
    expect(by('page.moved')[0]!.data).toMatchObject({
      from: { parentId: null, title: null, hidden: false },
      to: { parentId: parent, title: '주간 회의록', hidden: false },
      acrossTeamspaces: false,
    });
    expect(by('page.version_restored')[0]!.data).toEqual({ versionId });
    expect(by('page.trashed')[0]!.data).toEqual({ count: 1 });
    // 감사 내부 값(검증자 ID·부여 ID·스냅샷·휴지통 묶음·requestId)은 싣지 않는다
    const text = JSON.stringify(all.items.map((i) => i.data));
    for (const k of ['verifierId', 'grantId', 'snapshotId', 'trashBatchId', 'requestId'])
      expect(text).not.toContain(k);

    // 커서: 5개씩
    const p1 = await activity(choi, pid, '?limit=5');
    expect(p1.items).toHaveLength(5);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await activity(choi, pid, `?limit=5&cursor=${p1.nextCursor}`);
    const p3 = await activity(choi, pid, `?limit=5&cursor=${p2.nextCursor}`);
    expect([...p1.items, ...p2.items, ...p3.items].map((i) => i.id)).toEqual(
      all.items.map((i) => i.id),
    );
    expect(p3.nextCursor).toBeNull();
    expect((await choi.api('GET', `/pages/${pid}/activity?cursor=bad`)).status).toBe(400);
  });

  it('VRF-01 볼 수 없는 상위(이동 전 위치)는 제목·ID 없이 hidden, 다른 페이지 활동은 섞이지 않는다', async () => {
    const restricted = await pageId(h, '인사 평가 기준 (제한)');
    // kang은 제한 페이지를 볼 수 없다
    expect((await kang.api('GET', `/pages/${restricted}`)).status).toBe(404);
    const child = ok(
      await admin.api('POST', '/pages', { parentId: restricted, title: '옮겨질 공지' }),
    ).body.page.id as string;
    ok(await admin.api('POST', `/pages/${child}/move`, { teamspaceId: mgmtTs }));
    const r = await activity(kang, child);
    const moved = r.items.find((i) => i.action === 'page.moved')!;
    expect(moved.data.from).toEqual({ parentId: null, title: null, hidden: true });
    expect(moved.data.to).toEqual({ parentId: null, title: null, hidden: false });
    expect(JSON.stringify(r)).not.toContain('인사 평가 기준');
    expect(JSON.stringify(r)).not.toContain(restricted);
    // 같은 사람이 본 다른 페이지의 활동은 없다
    expect(r.items.every((i) => i.action === 'page.moved')).toBe(true);
  });
});
