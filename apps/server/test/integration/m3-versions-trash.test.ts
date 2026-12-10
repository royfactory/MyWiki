import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import { createStorage } from '../../src/common/infra/providers.js';
import { createLogger } from '../../src/common/infra/logger.js';
import { purgeExpiredTrash } from '../../src/modules/trash/purge.js';
import { recordEdit, snapshotPage, versionTick } from '../../src/modules/versions/snapshot.js';
import { Publisher } from '../../src/realtime/publisher/publisher.js';
import {
  clearRateLimits,
  connectRt,
  login,
  openDoc,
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
let kang: Session; // 공개 비멤버 (view)
let lim: Session; // IT 보안 소유자 (생산관리 view)

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150, storage: true });
  ws = h.workspaceId;
  [park, choi, kang, lim] = (await Promise.all(
    ['park.minsu', 'choi.jiwon', 'kang.dongwook', 'lim.junho'].map((u) => login(h, u)),
  )) as [Session, Session, Session, Session];
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const versions = async (pid: string) =>
  (
    await h.conn.pool.query(
      'SELECT id, reason, editors, title FROM page_versions WHERE page_id = $1 ORDER BY created_at, id',
      [pid],
    )
  ).rows;
const bodyText = async (pid: string) =>
  (await h.conn.pool.query('SELECT text_content FROM page_documents WHERE page_id = $1', [pid]))
    .rows[0].text_content as string;
const auditOf = async (action: string) =>
  (
    await h.conn.pool.query('SELECT * FROM audit_logs WHERE workspace_id = $1 AND action = $2', [
      ws,
      action,
    ])
  ).rows;
function typeInto(doc: Y.Doc, text: string, block = 0) {
  const el = doc.getXmlFragment('default').get(block) as Y.XmlElement;
  let t = el.get(0) as Y.XmlText | undefined;
  if (!t) {
    t = new Y.XmlText();
    el.insert(0, [t]);
  }
  t.insert(t.length, text);
}

describe('VER-01 스냅샷', () => {
  it('VER-01 편집 후 10분 유휴면 idle 스냅샷, 같은 내용은 다시 만들지 않는다', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    await h.conn.redis.del('collab:edit:pages');
    const c = await openDoc(h, choi, pid);
    typeInto(c.doc, ' 유휴 테스트', 1);
    await until(async () => (await bodyText(pid)).includes('유휴 테스트'), 5000, 'save');
    c.destroy();
    expect(await versionTick(h.conn.db, h.conn.redis, Date.now() + 60_000)).toBe(0); // 아직 유휴 아님
    expect(await versionTick(h.conn.db, h.conn.redis, Date.now() + 11 * 60_000)).toBe(1);
    const v = await versions(pid);
    expect(v.at(-1)).toMatchObject({ reason: 'idle', editors: [choi.userId] });
    expect(await snapshotPage(h.conn.db, ws, pid, 'manual', [])).toBeNull(); // content_hash 같음
  });

  it('VER-01 쉬지 않고 30분 편집하면 interval 스냅샷', async () => {
    const pid = await pageId(h, '불량 유형');
    const now = Date.now();
    await recordEdit(h.conn.redis, ws, pid, [choi.userId], now - 31 * 60_000);
    await recordEdit(h.conn.redis, ws, pid, [choi.userId], now);
    await h.conn.pool.query(
      `UPDATE page_documents SET content_hash = 'changed-' || content_hash WHERE page_id = $1`,
      [pid],
    );
    expect(await versionTick(h.conn.db, h.conn.redis, now + 1000)).toBe(1);
    expect((await versions(pid)).at(-1).reason).toBe('interval');
  });
});

describe('VER-02·03 버전 목록·미리 보기·비교·복원', () => {
  it('VER-02 VER-03 목록 → 미리 보기 → 현재와 비교 → 복원 (직전 스냅샷 + restored 메시지 + 이벤트)', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    const list = await kang.api('GET', `/pages/${pid}/versions`);
    expect(list.status).toBe(200);
    const vid = list.body.items[0].id;
    expect(list.body.items[0].editors[0].id).toBe(choi.userId);
    const prev = await kang.api('GET', `/versions/${vid}`);
    expect(JSON.stringify(prev.body.contentJson)).toContain('유휴 테스트');
    // 지금 본문을 바꾼다
    const c = await openDoc(h, choi, pid);
    typeInto(c.doc, ' 나중 수정', 1);
    await until(async () => (await bodyText(pid)).includes('나중 수정'), 5000, 'save');
    const diff = await kang.api('GET', `/versions/${vid}/diff`);
    expect(diff.status).toBe(200);
    const changed = diff.body.blocks.find((b: { status: string }) => b.status === 'changed');
    expect(changed.ops).toEqual(expect.arrayContaining([{ op: 'insert', text: ' 나중 수정' }]));
    expect(changed.blockId).toBeTruthy();
    expect((await kang.api('GET', `/versions/${vid}/diff?against=${uuidv7()}`)).status).toBe(404);
    // 복원: view는 403, 못 보는 사람·없는 버전은 404
    expect((await kang.api('POST', `/versions/${vid}/restore`)).status).toBe(403);
    expect((await choi.api('POST', `/versions/${uuidv7()}/restore`)).status).toBe(404);
    const r = await choi.api('POST', `/versions/${vid}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.snapshotId).toBeTruthy();
    await until(
      () => c.stateless.some((m) => m.type === 'restored' && m.versionId === vid),
      5000,
      'restored',
    );
    await until(
      () => !c.doc.getXmlFragment('default').toString().includes('나중 수정'),
      5000,
      'client',
    );
    expect(await bodyText(pid)).not.toContain('나중 수정');
    const all = await versions(pid);
    expect(all.find((x) => x.id === r.body.snapshotId).reason).toBe('before_restore');
    c.destroy();
  });

  it('VER-02 잠긴 페이지는 복원할 수 없다', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    const [v] = await versions(pid);
    expect((await park.api('PATCH', `/pages/${pid}`, { locked: true })).status).toBe(200);
    expect((await choi.api('POST', `/versions/${v.id}/restore`)).status).toBe(409);
    expect((await park.api('PATCH', `/pages/${pid}`, { locked: false })).status).toBe(200);
  });
});

describe('VER-04 휴지통', () => {
  it('VER-04 full만 목록에 보이고, 검색·미리 보기(읽기 전용) 후 원래 자리로 복원', async () => {
    const parent = await pageId(h, '품질 관리 매뉴얼');
    const child = await pageId(h, '불량 유형');
    const rt = await connectRt(h, kang);
    expect((await park.api('DELETE', `/pages/${parent}`)).status).toBe(200);
    const list = await park.api('GET', '/trash');
    expect(list.status).toBe(200);
    const item = list.body.items.find((i: { pageId: string }) => i.pageId === parent);
    expect(item).toMatchObject({
      title: '품질 관리 매뉴얼',
      descendantCount: 1,
      deletedBy: { id: park.userId },
    });
    expect(new Date(item.purgeAt).getTime() - new Date(item.deletedAt).getTime()).toBe(
      30 * 86_400_000,
    );
    expect(list.body.items.some((i: { pageId: string }) => i.pageId === child)).toBe(false); // 묶음 루트만
    expect((await park.api('GET', '/trash?q=매뉴얼')).body.items).toHaveLength(1);
    expect((await park.api('GET', '/trash?q=없는제목')).body.items).toHaveLength(0);
    expect((await choi.api('GET', '/trash')).body.items).toHaveLength(0); // edit는 못 본다
    // 휴지통 페이지 링크: 일반 조회는 404, 휴지통 조회(full)는 배너 정보 + 본문
    expect((await choi.api('GET', `/pages/${parent}`)).status).toBe(404);
    expect((await choi.api('GET', `/trash/${parent}`)).status).toBe(404);
    const t = await park.api('GET', `/trash/${parent}`);
    expect(t.status).toBe(200);
    expect(t.body.contentJson.type).toBe('doc');
    expect((await choi.api('POST', `/trash/${parent}/restore`)).status).toBe(404);
    expect((await choi.api('DELETE', `/trash/${parent}`)).status).toBe(404);
    const r = await park.api('POST', `/trash/${parent}/restore`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ restoredToOrigin: true, count: 2 });
    expect(r.body.treeItem.parentId).toBeNull();
    await rt.waitFor(
      (f) => f.t === 'ev' && f.type === 'page.restored' && f.data.pageIds.includes(parent),
    );
    rt.close();
    expect((await kang.api('GET', `/pages/${child}`)).status).toBe(200);
  });

  it('VER-04 원래 부모가 휴지통이면 팀스페이스 최상위로 복원', async () => {
    const parent = await pageId(h, '주간 회의록');
    const child = await pageId(h, '12월 2주차 회의');
    expect((await park.api('DELETE', `/pages/${child}`)).status).toBe(200);
    expect((await park.api('DELETE', `/pages/${parent}`)).status).toBe(200);
    const r = await park.api('POST', `/trash/${child}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.restoredToOrigin).toBe(false);
    expect(r.body.treeItem.parentId).toBeNull();
    const row = (
      await h.conn.pool.query(
        'SELECT parent_id, teamspace_id, ancestor_ids FROM pages WHERE id = $1',
        [child],
      )
    ).rows[0];
    expect(row.parent_id).toBeNull();
    expect(row.ancestor_ids).toEqual([]);
    expect((await park.api('POST', `/trash/${parent}/restore`)).status).toBe(200);
  });

  it('VER-04 영구 삭제: 하위·첨부 정리, tombstone, 감사 로그, 같은 ID 재사용 불가', async () => {
    const created = await park.api('POST', '/pages', { private: true, title: '지울 페이지' });
    const pid = created.body.page.id;
    const kid = (await park.api('POST', '/pages', { parentId: pid, title: '지울 하위' })).body.page
      .id;
    const up = await park.api('POST', '/files/uploads', {
      pageId: pid,
      name: 'a.txt',
      size: 3,
      mime: 'text/plain',
    });
    expect(up.status).toBe(201);
    await fetch(up.body.upload.url, {
      method: 'PUT',
      headers: up.body.upload.headers,
      body: 'abc',
    });
    expect((await park.api('DELETE', `/pages/${pid}`)).status).toBe(200);
    const rt = await connectRt(h, park);
    const r = await park.api('DELETE', `/trash/${pid}`);
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(2);
    const ev = await rt.waitFor((f) => f.t === 'ev' && f.type === 'page.purged');
    expect(ev.data).toEqual({ pageIds: [pid] }); // _userIds는 보내지 않는다
    const other = await connectRt(h, kang, { cursor: String(r.body.seq - 1) });
    await new Promise((res) => setTimeout(res, 300));
    expect(other.events().some((f) => f.type === 'page.purged')).toBe(false);
    other.close();
    rt.close();
    expect(
      (await h.conn.pool.query('SELECT 1 FROM pages WHERE id = ANY($1)', [[pid, kid]])).rowCount,
    ).toBe(0);
    expect(
      (await h.conn.pool.query('SELECT 1 FROM files WHERE id = $1', [up.body.file.id])).rowCount,
    ).toBe(0);
    expect(
      (await h.conn.pool.query('SELECT 1 FROM page_tombstones WHERE id = ANY($1)', [[pid, kid]]))
        .rowCount,
    ).toBe(2);
    const a = (await auditOf('page.purged')).find((x) => x.target_id === pid);
    expect(a.data).toMatchObject({ title: '지울 페이지', count: 2, files: 1 });
    expect((await park.api('POST', '/pages', { private: true, id: pid })).status).toBe(409);
    expect((await park.api('GET', `/trash/${pid}`)).status).toBe(404);
  });

  it('VER-04 보관 기간(워크스페이스 trashDays)이 지난 묶음은 cron이 영구 삭제', async () => {
    const pid = (await lim.api('POST', '/pages', { private: true, title: '오래된 휴지통' })).body
      .page.id;
    const fresh = (await lim.api('POST', '/pages', { private: true, title: '새 휴지통' })).body.page
      .id;
    await lim.api('DELETE', `/pages/${pid}`);
    await lim.api('DELETE', `/pages/${fresh}`);
    await h.conn.pool.query(
      `UPDATE workspaces SET settings = settings || '{"trashDays": 7}'::jsonb WHERE id = $1`,
      [ws],
    );
    await h.conn.pool.query(
      `UPDATE pages SET deleted_at = now() - interval '8 days' WHERE id = $1`,
      [pid],
    );
    const deps = {
      db: h.conn.db,
      storage: createStorage(h.config),
      publisher: new Publisher(h.conn.db, h.conn),
      logger: createLogger('worker', 'silent'),
      perms: h.perms,
    };
    expect(await purgeExpiredTrash(deps)).toBe(1);
    expect(
      (await h.conn.pool.query('SELECT id FROM pages WHERE id = ANY($1)', [[pid, fresh]])).rows.map(
        (x) => x.id,
      ),
    ).toEqual([fresh]);
    expect((await auditOf('page.purged')).find((x) => x.target_id === pid).actor_id).toBeNull();
    await h.conn.pool.query(
      `UPDATE workspaces SET settings = settings - 'trashDays' WHERE id = $1`,
      [ws],
    );
  });
});
