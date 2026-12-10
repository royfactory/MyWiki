import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import * as Y from 'yjs';
import { uuidv7 } from 'uuidv7';
import { createCollabServer } from '../../src/collab/server.js';
import { createLogger } from '../../src/common/infra/logger.js';
import {
  clearRateLimits,
  login,
  openDoc,
  pageId,
  sleep,
  startHarness,
  until,
  userId,
  type Harness,
  type Session,
} from '../integration/harness.js';

let h: Harness;
let ws: string;
let a: Session; // 생산관리 멤버 (edit)
let b: Session; // 생산관리 소유자 (full)
let viewer: Session; // 영업 (생산관리는 공개 비멤버 → view)

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  ws = h.workspaceId;
  a = await login(h, 'choi.jiwon');
  b = await login(h, 'park.minsu');
  viewer = await login(h, 'kang.dongwook');
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

/** 첫 문단 끝에 글자를 넣는다 */
function typeInto(doc: Y.Doc, text: string, block = 0) {
  const frag = doc.getXmlFragment('default');
  const el = frag.get(block) as Y.XmlElement;
  let t = el.get(0) as Y.XmlText | undefined;
  if (!t) {
    t = new Y.XmlText();
    el.insert(0, [t]);
  }
  t.insert(t.length, text);
}
const fragText = (doc: Y.Doc) => doc.getXmlFragment('default').toString();
const dbDoc = async (pid: string) =>
  (
    await h.conn.pool.query(
      'SELECT doc_version, content_json, text_content, ydoc_state FROM page_documents WHERE page_id = $1',
      [pid],
    )
  ).rows[0];

describe('COL-01 동시 편집', () => {
  it('COL-01 두 클라이언트의 동시 편집이 같은 결과로 수렴한다', async () => {
    const pid = await pageId(h, '12월 1주차 회의');
    const c1 = await openDoc(h, a, pid);
    const c2 = await openDoc(h, b, pid);
    expect(c1.readOnly).toBe(false);
    expect(fragText(c1.doc)).toContain('베트남 공장');
    typeInto(c1.doc, ' [A]', 1);
    typeInto(c2.doc, ' [B]', 1);
    await until(
      () =>
        fragText(c1.doc) === fragText(c2.doc) &&
        fragText(c1.doc).includes('[A]') &&
        fragText(c1.doc).includes('[B]'),
      5_000,
      'converge',
    );
    c1.destroy();
    c2.destroy();
  });

  it('COL-05 저장(디바운스) 후 DB에 반영되고, 서버를 새로 띄워도 다시 불러온다', async () => {
    const pid = await pageId(h, '12월 2주차 회의');
    const before = await dbDoc(pid);
    const c1 = await openDoc(h, a, pid);
    typeInto(c1.doc, ' 저장확인문구', 1);
    c1.doc.getText('title').insert(c1.doc.getText('title').length, ' (수정)');
    await until(
      async () => (await dbDoc(pid)).text_content.includes('저장확인문구'),
      5_000,
      'stored',
    );
    const after = await dbDoc(pid);
    expect(Number(after.doc_version)).toBeGreaterThan(Number(before.doc_version));
    expect(JSON.stringify(after.content_json)).toContain('저장확인문구');
    await until(
      async () =>
        (await h.conn.pool.query('SELECT title FROM pages WHERE id = $1', [pid])).rows[0].title ===
        '12월 2주차 회의 (수정)',
      3_000,
      'title',
    );
    const search = (
      await h.conn.pool.query('SELECT title, body_text FROM search_docs WHERE page_id = $1', [pid])
    ).rows[0];
    expect(search.body_text).toContain('저장확인문구');
    const ev = (
      await h.conn.pool.query(
        `SELECT type FROM events WHERE workspace_id = $1 AND $2 = ANY(page_ids) ORDER BY seq`,
        [ws, pid],
      )
    ).rows.map((r) => r.type);
    expect(ev).toEqual(expect.arrayContaining(['page.content_saved', 'page.updated']));
    // 본문은 이벤트에 싣지 않는다
    const data = (
      await h.conn.pool.query(
        `SELECT data FROM events WHERE type = 'page.content_saved' AND $1 = ANY(page_ids)`,
        [pid],
      )
    ).rows;
    expect(JSON.stringify(data)).not.toContain('저장확인문구');
    c1.destroy();

    // 새 collab 인스턴스 (재시작) → DB에서 다시 불러온다 (RT-09)
    const fresh = createCollabServer({
      config: h.config,
      connections: h.conn,
      logger: createLogger('collab', 'silent'),
      version: 't',
      debounceMs: 100,
    });
    await fresh.start();
    await new Promise<void>((r) => fresh.server.listen(0, '127.0.0.1', r));
    const url = `ws://127.0.0.1:${(fresh.server.address() as AddressInfo).port}/collab`;
    const c3 = await openDoc({ ...h, collabUrl: url }, b, pid);
    expect(fragText(c3.doc)).toContain('저장확인문구');
    expect(c3.doc.getText('title').toString()).toBe('12월 2주차 회의 (수정)');
    c3.destroy();
    await fresh.close();
  });

  it('COL-01 보기 권한자는 읽기 전용: 업데이트가 반영되지 않고 연결이 닫힌다', async () => {
    const pid = await pageId(h, '불량 유형');
    const editor = await openDoc(h, a, pid);
    const ro = await openDoc(h, viewer, pid);
    expect(ro.readOnly).toBe(true);
    const original = fragText(editor.doc);
    typeInto(ro.doc, ' 침입');
    await until(
      () => ro.closeReason !== null || !ro.provider.isAuthenticated,
      5_000,
      'readonly close',
    );
    await sleep(400);
    expect(fragText(editor.doc)).toBe(original);
    expect((await dbDoc(pid)).text_content).not.toContain('침입');
    editor.destroy();
    ro.destroy();
  });

  it('COL-01 티켓은 1회용이고 다른 페이지 문서에는 쓸 수 없다', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const other = await pageId(h, '불량 유형');
    const c1 = await openDoc(h, a, pid);
    const { HocuspocusProvider } = await import('@hocuspocus/provider');
    const WebSocket = (await import('ws')).default;
    const tryWith = async (name: string, token: string) => {
      let failed = false;
      const p = new HocuspocusProvider({
        url: h.collabUrl,
        name,
        token,
        document: new Y.Doc(),
        WebSocketPolyfill: WebSocket,
        onAuthenticationFailed: () => (failed = true),
      } as any);
      await until(() => failed || p.isSynced, 5_000, 'auth result');
      p.destroy();
      return failed;
    };
    expect(await tryWith(`page:${pid}`, c1.ticket)).toBe(true);
    const t = await a.api('POST', '/collab/tickets', { pageId: pid });
    expect(await tryWith(`page:${other}`, t.body.ticket)).toBe(true);
    c1.destroy();
  });
});

describe('COL-07 권한 변경 즉시 반영', () => {
  it('COL-07 편집 → 보기로 낮아지면 읽기 전용 전환(perm 메시지), 권한을 잃으면 5초 안에 연결 종료', async () => {
    const pid = await pageId(h, '사고 대응 절차');
    const me = await userId(h, 'kang.dongwook');
    const grantId = uuidv7();
    await h.conn.pool.query(
      `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, 'edit')`,
      [grantId, ws, pid, me],
    );
    await h.perms.changed(ws, { pageIds: [pid] });
    const c = await openDoc(h, viewer, pid);
    expect(c.readOnly).toBe(false);
    await h.conn.pool.query(`UPDATE page_grants SET role = 'view' WHERE id = $1`, [grantId]);
    const t0 = Date.now();
    await h.perms.changed(ws, { pageIds: [pid] });
    await until(
      () => c.stateless.some((m) => m.type === 'perm' && m.readOnly === true),
      5_000,
      'perm downgrade',
    );
    await h.conn.pool.query(`DELETE FROM page_grants WHERE id = $1`, [grantId]);
    await h.perms.changed(ws, { userIds: [me] });
    await until(
      () => c.closeReason !== null || !c.provider.isAuthenticated,
      5_000,
      'revoked close',
    );
    expect(Date.now() - t0).toBeLessThan(5_000);
    c.destroy();
  });
});

describe('04 §6.4 내부 명령', () => {
  it('COL-05 replace_content는 서비스 토큰이 있어야 하고, 열린 클라이언트에 반영·저장된다', async () => {
    const pid = await pageId(h, '신규 입사자 온보딩');
    const c = await openDoc(h, await login(h, 'oh.sungmin'), pid);
    const port = (h.collab.internalServer.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/internal/docs/${pid}/commands`;
    const cmd = {
      type: 'replace_content',
      actorId: await userId(h, 'admin'),
      reason: 'restore',
      payload: {
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { blockId: 'X1' },
              content: [{ type: 'text', text: '복원된 본문', marks: [{ type: 'bold' }] }],
            },
          ],
        },
      },
    };
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(cmd) })).status).toBe(401);
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(cmd),
    });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).docVersion).toBeGreaterThan(1);
    await until(() => fragText(c.doc).includes('복원된 본문'), 3_000, 'client sees command');
    expect(fragText(c.doc)).not.toContain('환영합니다');
    expect(c.stateless.some((m) => m.type === 'restored')).toBe(true);
    const saved = await dbDoc(pid);
    expect(saved.content_json.content[0].content[0]).toMatchObject({
      text: '복원된 본문',
      marks: [{ type: 'bold' }],
    });
    c.destroy();
  });
});

describe('COL-05 저장 충돌 (doc_version 낙관적 잠금)', () => {
  it('COL-05 두 인스턴스가 동시에 저장해도 두 변경이 모두 남는다 (merge 후 재저장)', async () => {
    const pid = await pageId(h, '출장 규정');
    const { state } = await h.collab.store.load(ws, pid);
    const d1 = new Y.Doc();
    const d2 = new Y.Doc();
    Y.applyUpdate(d1, state!);
    Y.applyUpdate(d2, state!);
    typeInto(d1, ' 인스턴스1', 1);
    typeInto(d2, ' 인스턴스2', 1);
    await Promise.all([
      h.collab.store.store(ws, pid, d1, null),
      h.collab.store.store(ws, pid, d2, null),
    ]);
    const saved = await dbDoc(pid);
    const merged = new Y.Doc();
    Y.applyUpdate(merged, saved.ydoc_state);
    expect(fragText(merged)).toContain('인스턴스1');
    expect(fragText(merged)).toContain('인스턴스2');
  });
});

describe('M1 편집기 스키마 연결 (04 §6.3)', () => {
  const command = async (pid: string, body: unknown) => {
    const port = (h.collab.internalServer.address() as AddressInfo).port;
    return fetch(`http://127.0.0.1:${port}/internal/docs/${pid}/commands`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.config.LIBRO_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  };

  it('COL-05 저장하면 editor로 정화하고 page_links·page_mentions·page_headings·page_attachments·search_docs를 갱신한다', async () => {
    const pid = await pageId(h, '출장 규정');
    const target = await pageId(h, '근태 규정');
    const me = await userId(h, 'choi.jiwon');
    const fileId = uuidv7();
    await h.conn.pool.query(
      `INSERT INTO files (id, workspace_id, page_id, storage_key, name, mime, size, status) VALUES ($1, $2, $3, 'k', 'a.png', 'image/png', 1, 'ready')`,
      [fileId, ws, pid],
    );
    const B = (n: number) => `01JF00000000000000000000${String(n).padStart(2, '0')}`;
    const r = await command(pid, {
      type: 'replace_content',
      actorId: await userId(h, 'admin'),
      reason: 'template',
      payload: {
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'heading',
              attrs: { level: 2, blockId: B(1) },
              content: [{ type: 'text', text: '출장 절차' }],
            },
            {
              type: 'paragraph',
              attrs: { blockId: B(2) },
              content: [
                { type: 'text', text: '담당 ' },
                { type: 'mention', attrs: { kind: 'user', id: me, label: '최지원' } },
                {
                  type: 'text',
                  text: ' 참고',
                  marks: [{ type: 'link', attrs: { href: `/p/${target}` } }],
                },
                {
                  type: 'text',
                  text: ' 위험',
                  marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                },
              ],
            },
            { type: 'image', attrs: { blockId: B(3), fileId, alt: '영수증' } },
            { type: 'script', content: [{ type: 'text', text: 'x' }] },
          ],
        },
      },
    });
    expect(r.status).toBe(200);
    const links = (
      await h.conn.pool.query(
        'SELECT target_page_id, block_id FROM page_links WHERE source_page_id = $1',
        [pid],
      )
    ).rows;
    expect(links).toEqual([{ target_page_id: target, block_id: B(2) }]);
    const mentions = (
      await h.conn.pool.query('SELECT user_id, block_id FROM page_mentions WHERE page_id = $1', [
        pid,
      ])
    ).rows;
    expect(mentions).toEqual([{ user_id: me, block_id: B(2) }]);
    const heads = (
      await h.conn.pool.query(
        'SELECT block_id, level, text FROM page_headings WHERE page_id = $1',
        [pid],
      )
    ).rows;
    expect(heads).toEqual([{ block_id: B(1), level: 2, text: '출장 절차' }]);
    expect(
      (await h.conn.pool.query('SELECT file_id FROM page_attachments WHERE page_id = $1', [pid]))
        .rows,
    ).toEqual([{ file_id: fileId }]);
    const doc = await dbDoc(pid);
    expect(JSON.stringify(doc.content_json)).not.toContain('javascript:');
    expect(doc.text_content).toContain(`출장 절차\u001F${B(1)}\n`);
    const s = (
      await h.conn.pool.query(
        'SELECT body_text, block_ids, block_offsets FROM search_docs WHERE page_id = $1',
        [pid],
      )
    ).rows[0];
    expect(s.body_text.split('\n')[0]).toBe('출장 절차');
    expect(s.block_ids.slice(0, 2)).toEqual([B(1), B(2)]);
    expect(s.block_offsets[0]).toBe(0);
  });

  it('COL-05 기반 시드 문서(prosemirror fragment)는 열 때 editor fragment(default)로 옮겨진다', async () => {
    const pid = await pageId(h, '영업 매뉴얼');
    const legacy = new Y.Doc();
    legacy.getText('title').insert(0, '영업 매뉴얼');
    const el = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, '옛 형식 본문');
    el.insert(0, [t]);
    legacy.getXmlFragment('prosemirror').insert(0, [el]);
    await h.conn.pool.query('UPDATE page_documents SET ydoc_state = $1 WHERE page_id = $2', [
      Buffer.from(Y.encodeStateAsUpdate(legacy)),
      pid,
    ]);
    const c = await openDoc(h, await login(h, 'jung.hyejin'), pid);
    expect(fragText(c.doc)).toContain('옛 형식 본문');
    c.destroy();
  });

  it('COL-06 10MB를 넘게 키우는 업데이트는 거부하고(doc.too_large) 연결을 닫는다, DB는 그대로', async () => {
    const pid = await pageId(h, '오더 접수');
    const c = await openDoc(h, await login(h, 'jung.hyejin'), pid);
    const before = Number((await dbDoc(pid)).doc_version);
    c.doc.getText('title').insert(0, 'x'.repeat(10.5 * 1024 * 1024));
    await until(
      () => c.stateless.some((m) => m.type === 'doc.too_large') || c.closeReason !== null,
      8_000,
      'too large',
    );
    await sleep(500);
    expect(Number((await dbDoc(pid)).doc_version)).toBe(before);
    c.destroy();
  }, 30_000);

  it('ADM-05 사용자당 공동 편집 연결은 50개까지', async () => {
    const s = await login(h, 'seo.jihoo');
    const pid = await pageId(h, '주간 회의록');
    const open: Array<Awaited<ReturnType<typeof openDoc>>> = [];
    for (let i = 0; i < 50; i++) open.push(await openDoc(h, s, pid));
    const extra = await openDoc(h, s, pid, { waitSync: false });
    await until(() => extra.authFailed !== null, 5_000, '51st rejected');
    for (const c of [...open, extra]) c.destroy();
  }, 60_000);
});

describe('M2 공동 편집', () => {
  it('COL-03 연결하면 역할·읽기 전용을 알려 주고(connected), 권한을 잃은 채 다시 연결하면 forbidden으로 거절된다', async () => {
    const pid = await pageId(h, '선적 일정');
    const me = await login(h, 'kwon.nari');
    const uid = await userId(h, 'kwon.nari');
    const gid = uuidv7();
    await h.conn.pool.query(
      `INSERT INTO page_grants (id, workspace_id, page_id, subject_type, subject_id, role) VALUES ($1, $2, $3, 'user', $4, 'edit')`,
      [gid, ws, pid, uid],
    );
    await h.perms.changed(ws, { pageIds: [pid] });
    const c = await openDoc(h, me, pid);
    await until(() => c.stateless.some((m) => m.type === 'connected'), 3_000, 'connected');
    expect(c.stateless.find((m) => m.type === 'connected')).toEqual({
      type: 'connected',
      role: 'edit',
      readOnly: false,
    });
    c.destroy();
    // 보기로 내려간 뒤 다시 연결: readOnly=true (오프라인 변경은 병합하지 않는다)
    await h.conn.pool.query(`UPDATE page_grants SET role = 'view' WHERE id = $1`, [gid]);
    await h.perms.changed(ws, { pageIds: [pid] });
    const v = await openDoc(h, me, pid);
    await until(() => v.stateless.some((m) => m.type === 'connected'), 3_000, 'connected ro');
    expect(v.stateless.find((m) => m.type === 'connected')).toMatchObject({
      readOnly: true,
      role: 'view',
    });
    v.destroy();
    // 권한을 잃은 뒤에는 티켓도 404, (티켓을 미리 받아 둔 경우) 연결은 forbidden
    const t = await me.api('POST', '/collab/tickets', { pageId: pid });
    await h.conn.pool.query(`DELETE FROM page_grants WHERE id = $1`, [gid]);
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'none' WHERE name = '영업'`);
    await h.perms.changed(ws, { scope: 'workspace' });
    expect((await me.api('POST', '/collab/tickets', { pageId: pid })).status).toBe(404);
    const { HocuspocusProvider } = await import('@hocuspocus/provider');
    const WebSocket = (await import('ws')).default;
    let reason: string | null = null;
    const p = new HocuspocusProvider({
      url: h.collabUrl,
      name: t.body.documentName,
      token: t.body.ticket,
      document: new Y.Doc(),
      WebSocketPolyfill: WebSocket,
      onAuthenticationFailed: ({ reason: r }: { reason: string }) => (reason = r),
    } as any);
    await until(() => reason !== null, 5_000, 'auth failed');
    expect(reason).toBe('forbidden');
    p.destroy();
    await h.conn.pool.query(`UPDATE teamspaces SET nonmember_role = 'view' WHERE name = '영업'`);
    await h.perms.changed(ws, { scope: 'workspace' });
  });

  it('COL-07 페이지를 잠그면 열린 세션이 읽기 전용으로, 휴지통으로 보내면 5초 안에 연결이 끊긴다', async () => {
    const owner = await login(h, 'park.minsu');
    const pid = (await owner.api('POST', '/pages', { private: true, title: 'COL-07' })).body.page
      .id;
    const c = await openDoc(h, owner, pid);
    const t0 = Date.now();
    await owner.api('PATCH', `/pages/${pid}`, { locked: true });
    await until(
      () => c.stateless.some((m) => m.type === 'perm' && m.readOnly === true),
      5_000,
      'lock → readonly',
    );
    await owner.api('PATCH', `/pages/${pid}`, { locked: false });
    await until(
      () => c.stateless.filter((m) => m.type === 'perm').at(-1)?.readOnly === false,
      5_000,
      'unlock',
    );
    expect((await owner.api('DELETE', `/pages/${pid}`)).status).toBe(200);
    await until(
      () => c.closeReason !== null || !c.provider.isAuthenticated,
      5_000,
      'trash → close',
    );
    expect(Date.now() - t0).toBeLessThan(10_000);
    c.destroy();
  });

  it('COL-05 협업 서버가 강제 종료돼도 클라이언트가 다시 연결해 남은 변경을 보내 유실이 없다', async () => {
    const owner = await login(h, 'park.minsu');
    const pid = (await owner.api('POST', '/pages', { private: true, title: '내구성' })).body.page
      .id;
    const mk = () =>
      createCollabServer({
        config: h.config,
        connections: h.conn,
        logger: createLogger('collab', 'silent'),
        version: 't',
        debounceMs: 30_000,
        maxDebounceMs: 60_000,
      });
    const first = mk();
    await first.start();
    await new Promise<void>((r) => first.server.listen(0, '127.0.0.1', r));
    const port = (first.server.address() as AddressInfo).port;
    const url = `ws://127.0.0.1:${port}/collab`;
    const { HocuspocusProvider } = await import('@hocuspocus/provider');
    const WebSocket = (await import('ws')).default;
    const ydoc = new Y.Doc();
    // 재연결마다 새 티켓 (1회용)
    const provider = new HocuspocusProvider({
      url,
      name: `page:${pid}`,
      token: async () => (await owner.api('POST', '/collab/tickets', { pageId: pid })).body.ticket,
      document: ydoc,
      WebSocketPolyfill: WebSocket,
      delay: 100,
      minDelay: 100,
      maxDelay: 300,
    } as any);
    await until(() => provider.isSynced, 5_000, 'synced');
    const el = ydoc.getXmlFragment('default').get(0) as Y.XmlElement;
    const tx = new Y.XmlText();
    tx.insert(0, '강제 종료 전 입력');
    el.insert(0, [tx]);
    await sleep(300); // 서버가 받았지만 (30초 디바운스라) 아직 저장 전
    expect(
      (await h.conn.pool.query('SELECT text_content FROM page_documents WHERE page_id = $1', [pid]))
        .rows[0].text_content,
    ).not.toContain('강제 종료 전');
    await first.crash();
    const second = mk();
    await second.start();
    await new Promise<void>((r) => second.server.listen(port, '127.0.0.1', r));
    await until(() => provider.isSynced && provider.isAuthenticated, 10_000, 'reconnected');
    provider.destroy(); // 마지막 연결이 닫히면 즉시 저장
    await until(
      async () =>
        (
          await h.conn.pool.query('SELECT text_content FROM page_documents WHERE page_id = $1', [
            pid,
          ])
        ).rows[0].text_content.includes('강제 종료 전 입력'),
      8_000,
      'stored after reconnect',
    );
    await second.close();
  }, 40_000);
});
