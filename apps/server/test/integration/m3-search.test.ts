import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import { createPostgresSearchProvider } from '@libro/providers';
import { reindexSearch } from '../../src/modules/search/reindex.js';
import {
  clearRateLimits,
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
let park: Session; // 생산관리 소유자
let kang: Session; // 영업 멤버, IT 보안 비멤버
let lim: Session; // IT 보안 소유자

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  [park, kang, lim] = (await Promise.all(
    ['park.minsu', 'kang.dongwook', 'lim.junho'].map((u) => login(h, u)),
  )) as [Session, Session, Session];
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

const search = (s: Session, q: string, filters: object = {}, extra: object = {}) =>
  s.api('POST', '/search', { q, filters, ...extra });
const titles = (r: { body: { items: Array<{ page: { title: string } }> } }) =>
  r.body.items.map((i) => i.page.title);
const tsId = async (name: string) =>
  (await h.conn.pool.query('SELECT id FROM teamspaces WHERE name = $1', [name])).rows[0]
    .id as string;

describe('SRCH-01 빠른 검색', () => {
  it('SRCH-01 제목 일치 + 경로, 볼 수 없는 페이지는 빠진다, 빈 q는 최근 방문', async () => {
    const r = await kang.api('GET', '/search/quick?q=매뉴얼');
    expect(r.status).toBe(200);
    expect(titles(r)).toEqual(expect.arrayContaining(['영업 매뉴얼', '품질 관리 매뉴얼']));
    const item = r.body.items.find(
      (i: { page: { title: string } }) => i.page.title === '영업 매뉴얼',
    );
    expect(item.titleMatches).toEqual([[3, 6]]);
    expect(item.page.teamspace.name).toBe('영업');
    expect(titles(await kang.api('GET', '/search/quick?q=보안'))).not.toContain('보안 정책');
    expect(titles(await lim.api('GET', '/search/quick?q=보안'))).toContain('보안 정책');
    const child = await kang.api('GET', '/search/quick?q=오더 접수');
    expect(child.body.items[0].path.map((p: { title?: string }) => p.title)).toEqual([
      '영업 매뉴얼',
    ]);
    await kang.api('POST', `/pages/${await pageId(h, '바이어 목록')}/visit`);
    expect(titles(await kang.api('GET', '/search/quick'))[0]).toBe('바이어 목록');
  });
});

describe('SRCH-02 전체 검색', () => {
  it('SRCH-02 본문 일치 구절과 위치·blockId, 1글자는 제목만', async () => {
    const r = await kang.api('POST', '/search', { q: '봉제' });
    expect(r.status).toBe(200);
    expect(titles(r)).toEqual(expect.arrayContaining(['품질 관리 매뉴얼', '불량 유형']));
    const hit = r.body.items.find((i: { page: { title: string } }) => i.page.title === '불량 유형');
    const sn = hit.snippets[0];
    expect(sn.field).toBe('body');
    const [s, e] = sn.matches[0];
    expect(sn.text.slice(s, e)).toBe('봉제');
    const doc = (
      await h.conn.pool.query('SELECT content_json FROM page_documents WHERE page_id = $1', [
        hit.page.id,
      ])
    ).rows[0].content_json;
    expect(doc.content.map((b: { attrs: { blockId: string } }) => b.attrs.blockId)).toContain(
      sn.blockId,
    );
    const one = await kang.api('POST', '/search', { q: '봉' });
    expect(one.body.titleOnlyApplied).toBe(true);
    expect(one.body.items.every((i: { snippets: unknown[] }) => i.snippets.length === 0)).toBe(
      true,
    );
    expect((await kang.api('POST', '/search', { q: '' })).status).toBe(400);
  });

  it('SRCH-02 필터: 팀스페이스·만든 사람·수정일·제목만·종류', async () => {
    const prod = await tsId('생산관리');
    const a = await search(kang, '매뉴얼', { teamspaceIds: [prod] });
    expect(titles(a)).toEqual(['품질 관리 매뉴얼']);
    expect(titles(await search(kang, '봉제', { titleOnly: true }))).toEqual([]);
    expect((await search(kang, '매뉴얼', { authorIds: [kang.userId] })).body.items).toEqual([]);
    expect(titles(await search(kang, '매뉴얼', { updated: '30d' }))).toContain('영업 매뉴얼');
    expect(
      (await search(kang, '매뉴얼', { updated: { to: '2000-01-01T00:00:00.000Z' } })).body.items,
    ).toEqual([]);
    const rows = await search(lim, '방화벽', { kinds: ['row'] });
    expect(titles(rows)).toContain('방화벽 정책 점검');
    expect(titles(await search(lim, '방화벽', { kinds: ['page'] }))).not.toContain(
      '방화벽 정책 점검',
    );
    expect(titles(await search(kang, '방화벽'))).toEqual([]);
  });

  it('SRCH-02 커서로 다음 쪽', async () => {
    const first = await search(lim, '정', {}, { limit: 1 });
    expect(first.body.items).toHaveLength(1);
    expect(first.body.total).toBeGreaterThan(1);
    const second = await search(lim, '정', {}, { limit: 1, cursor: first.body.nextCursor });
    expect(second.body.items[0].page.id).not.toBe(first.body.items[0].page.id);
  });
});

describe('SRCH-03 권한', () => {
  it('SRCH-03 볼 수 없는 페이지는 본문이 일치해도 안 나오고, 색인이 낡아도 can()이 거른다', async () => {
    expect(titles(await search(kang, '비밀번호'))).toEqual([]);
    expect(titles(await search(lim, '비밀번호'))).toEqual(['보안 정책']);
    // 색인 권한 값이 낡은 경우 (예: 옛 공개 팀스페이스 값)
    const hidden = await pageId(h, '보안 정책');
    await h.conn.pool.query('UPDATE search_docs SET teamspace_id = $2 WHERE page_id = $1', [
      hidden,
      await tsId('영업'),
    ]);
    expect(titles(await search(kang, '비밀번호'))).toEqual([]);
    await h.conn.pool.query('UPDATE search_docs SET teamspace_id = $2 WHERE page_id = $1', [
      hidden,
      await tsId('IT 보안'),
    ]);
  });

  it('SRCH-03 휴지통 페이지는 검색에서 빠지고 복원하면 돌아온다', async () => {
    const pid = await pageId(h, '선적 일정');
    const owner = await login(h, 'jung.hyejin');
    expect((await owner.api('DELETE', `/pages/${pid}`)).status).toBe(200);
    expect(titles(await search(kang, '선적'))).not.toContain('선적 일정');
    expect(titles(await kang.api('GET', '/search/quick?q=선적'))).not.toContain('선적 일정');
    expect((await owner.api('POST', `/trash/${pid}/restore`)).status).toBe(200);
    expect(titles(await search(kang, '선적'))).toContain('선적 일정');
  });
});

describe('SRCH-04 색인 갱신', () => {
  it('SRCH-04 편집한 본문·댓글이 10초 안에 검색된다', async () => {
    const pid = await pageId(h, '12월 2주차 회의');
    const c = await openDoc(h, park, pid);
    const el = c.doc.getXmlFragment('default').get(1) as Y.XmlElement;
    const t = el.get(0) as Y.XmlText;
    t.insert(t.length, ' 자카드원단');
    const t0 = Date.now();
    await until(
      async () => titles(await search(kang, '자카드원단')).includes('12월 2주차 회의'),
      10_000,
      'search',
    );
    expect(Date.now() - t0).toBeLessThan(10_000);
    c.destroy();
    const cm = await park.api('POST', `/pages/${pid}/comments`, {
      kind: 'page',
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '다음 주 샘플검수 일정' }] },
        ],
      },
    });
    expect(cm.status).toBe(201);
    const r = await search(kang, '샘플검수');
    expect(titles(r)).toContain('12월 2주차 회의');
    expect(r.body.items[0].snippets[0]).toMatchObject({ field: 'comment', blockId: null });
  });

  it('SRCH-04 재구축: 색인이 지워져도 다시 만든다 (서비스 중단 없이 UPSERT)', async () => {
    const pid = await pageId(h, '바이어 목록');
    await h.conn.pool.query('DELETE FROM search_docs WHERE page_id = $1', [pid]);
    expect(titles(await search(kang, '바이어 목록'))).not.toContain('바이어 목록');
    const n = await reindexSearch(h.conn.db, createPostgresSearchProvider(h.conn.pool), {
      workspaceId: ws,
    });
    expect(n).toBeGreaterThan(10);
    expect(titles(await search(kang, '바이어 목록'))).toContain('바이어 목록');
  });
});
