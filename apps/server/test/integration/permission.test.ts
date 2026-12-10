import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { visibleClause } from '../../src/common/permission/permission.service.js';
import { pageId, startHarness, userId, type Harness } from './harness.js';

let h: Harness;
let ws: string;
const subj = async (handle: string) => ({ userId: await userId(h, handle), workspaceId: ws });

beforeAll(async () => {
  h = await startHarness();
  ws = h.workspaceId;
}, 240_000);
afterAll(async () => h?.close());

const role = async (handle: string, title: string) => {
  const d = await h.perms.can(await subj(handle), 'page.read', await pageId(h, title));
  return d.allowed ? d.role : null;
};

describe('PERM-02 can() 시드 데이터', () => {
  it('PERM-02 팀스페이스 멤버(그룹 경유)는 member_role(edit), 소유자는 full', async () => {
    expect(await role('choi.jiwon', '주간 회의록')).toBe('edit');
    expect(await role('park.minsu', '주간 회의록')).toBe('full');
    expect(await role('choi.jiwon', '12월 1주차 회의')).toBe('edit');
  });
  it('WS-02 공개 팀스페이스 비멤버는 view, 편집은 403(보이지만 동작 불가)', async () => {
    expect(await role('kang.dongwook', '품질 관리 매뉴얼')).toBe('view');
    const d = await h.perms.can(
      await subj('kang.dongwook'),
      'page.edit',
      await pageId(h, '품질 관리 매뉴얼'),
    );
    expect(d).toMatchObject({ allowed: false, reason: 'forbidden' });
  });
  it('PERM-06 비공개 팀스페이스(IT 보안) 페이지는 비멤버에게 404, 관리자도 멤버가 아니면 404', async () => {
    expect(await role('kang.dongwook', '보안 정책')).toBeNull();
    expect(await role('manager', '보안 정책')).toBeNull();
    expect(await role('admin', '보안 정책')).toBeNull();
    expect(await role('han.yuna', '보안 정책')).toBe('edit');
  });
  it('PERM-03 상속을 끊은 페이지는 직접 부여만, 하위는 그 경계를 따른다', async () => {
    expect(await role('oh.sungmin', '인사')).toBe('edit');
    expect(await role('oh.sungmin', '인사 평가 기준 (제한)')).toBeNull();
    expect(await role('oh.sungmin', '2026 평가 일정')).toBeNull();
    expect(await role('manager', '인사 평가 기준 (제한)')).toBe('edit');
    expect(await role('manager', '2026 평가 일정')).toBe('edit');
    expect(await role('admin', '2026 평가 일정')).toBe('full');
    // 공개 팀스페이스 비멤버도 제한 페이지는 못 본다
    expect(await role('kang.dongwook', '인사 평가 기준 (제한)')).toBeNull();
  });
  it('PERM-02 §19.3 개인 공간은 주인만', async () => {
    expect(await role('admin', '내 메모')).toBe('full');
    expect(await role('manager', '내 메모')).toBeNull();
  });
  it('PERM-02 규칙 7 DB 행은 DB 페이지 권한을 따른다', async () => {
    expect(await role('kwon.nari', '방화벽 정책 점검')).toBe('edit');
    expect(await role('kang.dongwook', '방화벽 정책 점검')).toBeNull();
  });
  it('PERM-06 다른 워크스페이스 ID로는 볼 수 없다', async () => {
    const d = await h.perms.can(
      { userId: await userId(h, 'admin'), workspaceId: uuidv7() },
      'page.read',
      await pageId(h, '회사 규정'),
    );
    expect(d.allowed).toBe(false);
  });
});

describe('PERM-02 변경 후 반영 (에포크 캐시)', () => {
  it('PERM-04 부여를 추가하고 changed()를 부르면 캐시가 무효화된다', async () => {
    const s = await subj('kang.dongwook');
    const pid = await pageId(h, '사고 대응 절차');
    expect(await h.perms.pageRole(s, pid)).toBeNull();
    await h.conn.pool.query(
      `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, 'comment')`,
      [uuidv7(), ws, pid, s.userId],
    );
    expect(await h.perms.pageRole(s, pid)).toBeNull(); // 캐시
    await h.perms.changed(ws, { pageIds: [pid] });
    expect(await h.perms.pageRole(s, pid)).toBe('comment');
    // 부모(보이지 않음)는 그대로 숨김, 형제도 숨김
    expect(await role('kang.dongwook', '보안 정책')).toBeNull();
    await h.conn.pool.query(`DELETE FROM page_grants WHERE page_id = $1 AND subject_id = $2`, [
      pid,
      s.userId,
    ]);
    await h.perms.changed(ws, { pageIds: [pid] });
  });
  it('PERM-02 규칙 6 보관된 팀스페이스는 view 상한, VER-04 휴지통 페이지는 full의 trash.* 만', async () => {
    const tsId = (await h.conn.pool.query(`SELECT id FROM teamspaces WHERE name = '영업'`)).rows[0]
      .id;
    await h.conn.pool.query(`UPDATE teamspaces SET archived_at = now() WHERE id = $1`, [tsId]);
    await h.perms.changed(ws, { scope: 'workspace' });
    expect(await role('jung.hyejin', '영업 매뉴얼')).toBe('view');
    await h.conn.pool.query(`UPDATE teamspaces SET archived_at = NULL WHERE id = $1`, [tsId]);
    const pid = await pageId(h, '선적 일정');
    await h.conn.pool.query(`UPDATE pages SET deleted_at = now() WHERE id = $1`, [pid]);
    await h.perms.changed(ws, { pageIds: [pid] });
    const owner = await subj('jung.hyejin');
    const member = await subj('kang.dongwook');
    expect((await h.perms.can(owner, 'page.read', pid)).allowed).toBe(false);
    expect((await h.perms.can(owner, 'trash.restore', pid)).allowed).toBe(true);
    expect((await h.perms.can(member, 'trash.read', pid)).allowed).toBe(false);
    await h.conn.pool.query(`UPDATE pages SET deleted_at = NULL WHERE id = $1`, [pid]);
    await h.perms.changed(ws, { scope: 'workspace' });
  });
  it('PAGE-05 잠긴 페이지는 편집이 PAGE_LOCKED', async () => {
    const pid = await pageId(h, '바이어 목록');
    await h.conn.pool.query(`UPDATE pages SET locked_at = now() WHERE id = $1`, [pid]);
    const d = await h.perms.can(await subj('kang.dongwook'), 'page.edit', pid);
    expect(d).toMatchObject({ allowed: false, reason: 'locked' });
    expect((await h.perms.can(await subj('kang.dongwook'), 'comment.create', pid)).allowed).toBe(
      true,
    );
    await h.conn.pool.query(`UPDATE pages SET locked_at = NULL WHERE id = $1`, [pid]);
  });
});

describe('PERM-06 04 §7.3 visibleClause() = can() (모든 사용자 × 모든 페이지)', () => {
  it('PERM-06 목록 필터와 단일 판정이 어긋나지 않는다 (pages, search_docs 모두)', async () => {
    const users = (await h.conn.pool.query(`SELECT id, email FROM users`)).rows;
    const pages = (
      await h.conn.pool.query(
        `SELECT id, title, kind FROM pages WHERE kind <> 'row' AND deleted_at IS NULL`,
      )
    ).rows;
    let checked = 0;
    for (const u of users) {
      const s = { userId: u.id, workspaceId: ws };
      const vis = await h.perms.visibility(s);
      const listed = new Set(
        (
          await h.conn.db.execute<{ id: string }>(
            sql`SELECT p.id FROM pages p WHERE p.workspace_id = ${ws} AND ${visibleClause('p', vis)}`,
          )
        ).rows.map((r) => r.id),
      );
      const searched = new Set(
        (
          await h.conn.db.execute<{ page_id: string }>(
            sql`SELECT s.page_id FROM search_docs s WHERE s.workspace_id = ${ws} AND ${visibleClause('s', vis)}`,
          )
        ).rows.map((r) => r.page_id),
      );
      for (const p of pages) {
        const d = await h.perms.can(s, 'page.read', p.id);
        expect(listed.has(p.id), `${u.email} ${p.title}`).toBe(d.allowed);
        expect(searched.has(p.id), `search ${u.email} ${p.title}`).toBe(d.allowed);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});
