import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import { clearRateLimits, login, startHarness, type Harness, type Session } from './harness.js';

// PAGE-07 홈 목록의 인라인 DB·DB 행 표시, NOTI-01 공유 알림 data.role

let h: Harness;
let worker: ReturnType<typeof createJobRunner>;
let s: Session;

beforeAll(async () => {
  h = await startHarness();
  s = await login(h, 'seo.jihoo');
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
}, 240_000);
afterAll(async () => {
  await worker?.convert.close();
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

describe('홈 · 알림 표시 보정', () => {
  it('PAGE-07 · DB-01 · DB-06 홈: 인라인 DB는 호스트 페이지로(한 번만), DB 행은 DB 이름과 함께', async () => {
    const host = (await s.api('POST', '/pages', { private: true, title: '호스트 문서' })).body.page
      .id;
    const inline = (await s.api('POST', '/databases', { inlineIn: host, title: '' })).body.database
      .id;
    const full = (await s.api('POST', '/databases', { private: true, title: '업무 DB' })).body
      .database.id;
    const row = (await s.api('POST', `/databases/${full}/rows`, { title: '첫 업무' })).body.row.id;
    for (const id of [inline, host, row]) await s.api('POST', `/pages/${id}/visit`);
    // 인라인 DB를 내가 마지막으로 고친 것으로
    await h.conn.pool.query('UPDATE pages SET updated_by = $2, updated_at = now() WHERE id = $1', [
      inline,
      s.userId,
    ]);
    const home = (await s.api('GET', '/home')).body;
    const visits = home.recentVisits.map((v: any) => v.page);
    expect(visits.map((p: any) => p.id)).not.toContain(inline);
    expect(visits.filter((p: any) => p.id === host).length).toBe(1);
    const r = visits.find((p: any) => p.id === row);
    expect(r).toMatchObject({
      kind: 'row',
      title: '첫 업무',
      database: { id: full, title: '업무 DB' },
    });
    const edited = home.recentlyEdited.map((v: any) => v.page.id);
    expect(edited).not.toContain(inline);
    expect(edited).toContain(host);
    const recent = (await s.api('GET', '/me/recent')).body.items.map((v: any) => v.page.id);
    expect(recent).not.toContain(inline);
  });

  it('NOTI-01 공유 알림 data에 받은 역할(role)이 있다 (볼 수 없게 되면 data는 비고 accessible=false)', async () => {
    const owner = await login(h, 'park.minsu');
    const pid = (await owner.api('POST', '/pages', { private: true, title: '공유 알림' })).body.page
      .id;
    await owner.api('POST', `/pages/${pid}/grants`, {
      subjectType: 'user',
      subjectId: s.userId,
      role: 'comment',
    });
    for (let i = 0; i < 10; i++) if ((await worker.runner.runBatch(20)) === 0) break;
    const list = (await s.api('GET', '/notifications')).body.items;
    const n = list.find((x: any) => x.type === 'shared' && x.pageId === pid);
    expect(n).toMatchObject({ accessible: true, data: { role: 'comment' } });
  });
});
