import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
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

// M3·M4·ADM 보안 검토 수정 (높음 1, 중간 2~5, 낮음 6~10). 이름의 SEC-* 는 검토 항목 번호

let h: Harness;
let ws: string;
let insider: Session; // han.yuna (IT 보안 멤버)
let attacker: Session; // kang.dongwook (IT 보안 비멤버)
let hidden: string; // IT 보안 '보안 정책'
let secretFile: string; // hidden에 첨부된 파일

const q = (text: string, params: unknown[] = []) => h.conn.pool.query(text, params);
const attachments = async (pid: string) =>
  (await q('SELECT file_id FROM page_attachments WHERE page_id = $1', [pid])).rows.map(
    (r) => r.file_id,
  );
const content = async (pid: string) =>
  JSON.stringify(
    (await q('SELECT content_json FROM page_documents WHERE page_id = $1', [pid])).rows[0]
      ?.content_json,
  );
const imageDoc = (fileId: string) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: { blockId: null }, content: [{ type: 'text', text: '앞' }] },
    { type: 'image', attrs: { fileId, blockId: null } },
  ],
});

beforeAll(async () => {
  h = await startHarness({ storage: true });
  ws = h.workspaceId;
  insider = await login(h, 'han.yuna');
  attacker = await login(h, 'kang.dongwook');
  hidden = await pageId(h, '보안 정책');
  secretFile = uuidv7();
  await q(
    `INSERT INTO files (id, workspace_id, page_id, uploader_id, storage_key, name, mime, size, status, detected_mime)
     VALUES ($1, $2, $3, $4, 'k-secret', '비밀.png', 'image/png', 1, 'ready', 'image/png')`,
    [secretFile, ws, hidden, insider.userId],
  );
  await q(`INSERT INTO page_attachments (page_id, file_id, workspace_id) VALUES ($1, $2, $3)`, [
    hidden,
    secretFile,
    ws,
  ]);
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

describe('SEC-1 템플릿·버전 복원으로 파일 권한 우회', () => {
  it('SEC-1 공동 편집으로 넣은 볼 수 없는 파일 노드는 저장 때 본문에서 지운다', async () => {
    const pid = (await attacker.api('POST', '/pages', { private: true, title: '노드 삽입' })).body
      .page.id;
    const c = await openDoc(h, attacker, pid);
    const img = new Y.XmlElement('image');
    img.setAttribute('fileId', secretFile);
    img.setAttribute('blockId', '01JF0000000000000000000077');
    c.doc.getXmlFragment('default').insert(0, [img]);
    // 저장 때 노드가 지워지면 본문이 그대로라 doc_version이 안 오를 수 있다 → 클라이언트에서 사라질 때까지
    await until(
      () => !c.doc.getXmlFragment('default').toJSON().includes(secretFile),
      8_000,
      'client scrub',
    );
    expect(await content(pid)).not.toContain(secretFile);
    expect(await attachments(pid)).toEqual([]);
    await until(
      () => !c.doc.getXmlFragment('default').toJSON().includes(secretFile),
      5_000,
      'client scrub',
    );
    c.destroy();
  });

  it('SEC-1 템플릿으로 저장할 때 저장하는 사람이 볼 수 없는 fileId는 빠진다', async () => {
    const pid = (await attacker.api('POST', '/pages', { private: true, title: '옛 본문' })).body
      .page.id;
    // 이전 버그로 남은 노드(첨부 없이 본문에만)를 흉내 낸다
    await q('UPDATE page_documents SET content_json = $2 WHERE page_id = $1', [
      pid,
      JSON.stringify(imageDoc(secretFile)),
    ]);
    const t = await attacker.api('POST', '/templates', {
      fromPageId: pid,
      scope: 'user',
      name: '훔친 템플릿',
    });
    expect(t.status).toBe(201);
    const row = (await q('SELECT content_json FROM templates WHERE id = $1', [t.body.id])).rows[0];
    expect(JSON.stringify(row.content_json)).not.toContain(secretFile);
  });

  it('SEC-1 템플릿 적용(새 페이지·빈 페이지 채우기)은 원본 페이지 첨부 + 적용자가 볼 수 있는 파일만', async () => {
    // 이미 저장된(옛) 템플릿에 남의 fileId가 있는 경우
    const src = (await attacker.api('POST', '/pages', { private: true, title: '원본' })).body.page
      .id;
    const tid = uuidv7();
    await q(
      `INSERT INTO templates (id, workspace_id, scope, owner_user_id, name, title, content_json, source_page_id, created_by)
       VALUES ($1, $2, 'user', $3, '옛 템플릿', '옛', $4, $5, $3)`,
      [tid, ws, attacker.userId, JSON.stringify(imageDoc(secretFile)), src],
    );
    const created = await attacker.api('POST', `/templates/${tid}/apply`, { private: true });
    expect(created.status).toBe(200);
    const newId = created.body.created.page.id;
    expect(await attachments(newId)).toEqual([]);
    expect(await content(newId)).not.toContain(secretFile);
    // 빈 페이지 채우기 (collab replace_content)
    const empty = (await attacker.api('POST', '/pages', { private: true })).body.page.id;
    const filled = await attacker.api('POST', `/templates/${tid}/apply`, { pageId: empty });
    expect(filled.body.mode).toBe('filled');
    expect(await attachments(empty)).toEqual([]);
    expect(await content(empty)).not.toContain(secretFile);
    expect((await attacker.api('GET', `/files/${secretFile}/url`)).status).toBe(404);
    // 정상: 볼 수 있는 사람이 만든 템플릿은 파일이 그대로 따라간다
    await q('UPDATE page_documents SET content_json = $2 WHERE page_id = $1', [
      hidden,
      JSON.stringify(imageDoc(secretFile)),
    ]);
    const own = await insider.api('POST', '/templates', {
      fromPageId: hidden,
      scope: 'user',
      name: '보안 템플릿',
    });
    const mine = (await insider.api('POST', '/pages', { private: true })).body.page.id;
    await insider.api('POST', `/templates/${own.body.id}/apply`, { pageId: mine });
    expect(await attachments(mine)).toContain(secretFile);
  });

  it('SEC-1 버전 복원: 그 버전의 옛 첨부만 허용, 끼워 넣은 fileId는 지운다', async () => {
    const pid = (await attacker.api('POST', '/pages', { private: true, title: '복원 대상' })).body
      .page.id;
    const vid = uuidv7();
    const state = (await q('SELECT ydoc_state FROM page_documents WHERE page_id = $1', [pid]))
      .rows[0].ydoc_state;
    await q(
      `INSERT INTO page_versions (id, page_id, workspace_id, ydoc_state, content_json, title, content_hash, editors, reason)
       VALUES ($1, $2, $3, $4, $5, '복원 대상', 'x', ARRAY[$6]::uuid[], 'manual')`,
      [vid, pid, ws, state, JSON.stringify(imageDoc(secretFile)), attacker.userId],
    );
    const r = await attacker.api('POST', `/versions/${vid}/restore`);
    expect(r.status).toBe(200);
    expect(await attachments(pid)).toEqual([]);
    expect(await content(pid)).not.toContain(secretFile);
    // 정상: 그 페이지의 옛 첨부(version_attachments)는 복원된다
    const v2 = uuidv7();
    await q(
      `INSERT INTO page_versions (id, page_id, workspace_id, ydoc_state, content_json, title, content_hash, editors, reason)
       VALUES ($1, $2, $3, $4, $5, '보안 정책', 'y', ARRAY[$6]::uuid[], 'manual')`,
      [v2, hidden, ws, state, JSON.stringify(imageDoc(secretFile)), insider.userId],
    );
    await q('INSERT INTO version_attachments (version_id, file_id) VALUES ($1, $2)', [
      v2,
      secretFile,
    ]);
    expect((await insider.api('POST', `/versions/${v2}/restore`)).status).toBe(200);
    expect(await attachments(hidden)).toContain(secretFile);
  });

  it('SEC-1 DB 행 템플릿 본문의 볼 수 없는 파일은 행에 붙지 않는다', async () => {
    const db = await attacker.api('POST', '/databases', { private: true, title: '내 DB' });
    expect(db.status).toBe(201);
    const dbId = db.body.database.id;
    const tpl = await attacker.api('POST', `/databases/${dbId}/row-templates`, {
      name: '파일 템플릿',
      contentJson: imageDoc(secretFile),
    });
    expect(tpl.status).toBe(201);
    const row = await attacker.api('POST', `/databases/${dbId}/rows`, { templateId: tpl.body.id });
    expect(row.status).toBe(201);
    expect(await attachments(row.body.row.id)).toEqual([]);
  });
});

describe('SEC-2 휴지통 하위의 권한 경로·복원 위치', () => {
  it('SEC-2 휴지통에 있는 하위도 이동·상속 변경 때 경로를 다시 계산한다', async () => {
    const s = await login(h, 'choi.jiwon');
    const a = (await s.api('POST', '/pages', { private: true, title: 'A' })).body.page.id;
    const b = (await s.api('POST', '/pages', { parentId: a, title: 'B' })).body.page.id;
    const c = (await s.api('POST', '/pages', { private: true, title: 'C' })).body.page.id;
    expect((await s.api('DELETE', `/pages/${b}`)).status).toBe(200);
    expect((await s.api('POST', `/pages/${a}/move`, { parentId: c })).status).toBe(200);
    const row = async (id: string) =>
      (await q('SELECT ancestor_ids, inherit_path FROM pages WHERE id = $1', [id])).rows[0];
    expect((await row(b)).ancestor_ids).toEqual([c, a]);
    expect((await row(b)).inherit_path).toEqual([c, a, b]);
    // 상속 끄기 → 휴지통 하위 경로도 경계부터
    expect((await s.api('PUT', `/pages/${a}/inherit`, { inherit: false })).status).toBe(200);
    expect((await row(b)).inherit_path).toEqual([a, b]);
    const sd = (await q('SELECT inherit_path FROM search_docs WHERE page_id = $1', [b])).rows[0];
    expect(sd.inherit_path).toEqual([a, b]);
  });

  it('SEC-2 복원 위치에 만들 권한이 없으면 다음 후보(팀스페이스 최상위 → 내 개인 공간)', async () => {
    const owner = await login(h, 'jung.hyejin');
    const ts = await owner.api('POST', '/teamspaces', {
      name: '복원 시험',
      visibility: 'open',
      nonmemberRole: 'view',
    });
    const tsId = ts.body.teamspace.id;
    const parent = (await owner.api('POST', '/pages', { teamspaceId: tsId, title: '부모' })).body
      .page.id;
    const child = (await owner.api('POST', '/pages', { parentId: parent, title: '자식' })).body.page
      .id;
    const guest = await login(h, 'seo.jihoo');
    expect(
      (
        await owner.api('POST', `/pages/${child}/grants`, {
          subjectType: 'user',
          subjectId: guest.userId,
          role: 'full',
        })
      ).status,
    ).toBe(200);
    expect((await guest.api('DELETE', `/pages/${child}`)).status).toBe(200);
    const r = await guest.api('POST', `/trash/${child}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.restoredToOrigin).toBe(false);
    const p = (
      await q('SELECT parent_id, teamspace_id, owner_user_id FROM pages WHERE id = $1', [child])
    ).rows[0];
    expect(p).toEqual({ parent_id: null, teamspace_id: null, owner_user_id: guest.userId });
  });
});

describe('SEC-3 클라이언트 ID 재사용', () => {
  it('SEC-3 영구 삭제된 ID로 DB 행·페이지를 만들 수 없다 (API 409, DB 트리거)', async () => {
    const s = await login(h, 'oh.sungmin');
    const db = (await s.api('POST', '/databases', { private: true, title: '행 DB' })).body.database
      .id;
    const id = uuidv7();
    expect((await s.api('POST', `/databases/${db}/rows`, { id })).status).toBe(201);
    expect((await s.api('POST', `/databases/${db}/rows`, { id })).status).toBe(409);
    const p = (await s.api('POST', '/pages', { private: true, title: '지울 것' })).body.page.id;
    await s.api('DELETE', `/pages/${p}`);
    expect((await s.api('DELETE', `/trash/${p}`)).status).toBe(200);
    expect((await s.api('POST', `/databases/${db}/rows`, { id: p })).status).toBe(409);
    await expect(
      q(
        `INSERT INTO pages (id, workspace_id, sort_key, title, created_by) VALUES ($1, $2, 'a0', 'x', $3)`,
        [p, ws, s.userId],
      ),
    ).rejects.toThrow(/영구 삭제된 페이지 ID/);
  });
});

describe('SEC-4 CSV 가져오기·내보내기', () => {
  it('SEC-4 uploadId는 1회용, 가져오기·내보내기 감사 로그', async () => {
    const s = await login(h, 'lim.junho');
    const up = await s.api('POST', '/databases/csv-uploads', '이름,값\n가,1\n나,2\n', {
      'content-type': 'text/csv',
    });
    expect(up.status).toBe(201);
    const body = {
      uploadId: up.body.uploadId,
      private: true,
      title: 'CSV DB',
      titleIndex: 0,
      columns: [{ index: 1, name: '값', type: 'number' }],
    };
    const first = await s.api('POST', '/databases/import', body);
    expect(first.status).toBe(201);
    expect((await s.api('POST', '/databases/import', body)).status).toBe(404);
    const dbId = first.body.databaseId;
    const a = (
      await q(`SELECT data FROM audit_logs WHERE action = 'db.csv_imported' AND target_id = $1`, [
        dbId,
      ])
    ).rows;
    expect(a[0].data).toMatchObject({ mode: 'new', rows: 2 });
    const views = (await s.api('GET', `/databases/${dbId}`)).body.views;
    const ex = await s.api('GET', `/databases/${dbId}/export.csv?viewId=${views[0].id}`);
    expect(ex.status).toBe(200);
    expect(
      (
        await q(`SELECT 1 FROM audit_logs WHERE action = 'db.csv_exported' AND target_id = $1`, [
          dbId,
        ])
      ).rowCount,
    ).toBe(1);
  });
});

describe('SEC-6~9 낮음', () => {
  it('SEC-6 관리자는 비활성 사용자의 개인 공간을 자기에게 넘길 수 없다', async () => {
    const admin = await login(h, 'manager');
    const target = await login(h, 'yoon.seoyeon');
    await admin.api('PATCH', `/admin/members/${target.userId}`, { active: false });
    const r = await admin.api('POST', `/admin/members/${target.userId}/transfer-private`, {
      toUserId: admin.userId,
    });
    expect(r.status).toBe(403);
    await admin.api('PATCH', `/admin/members/${target.userId}`, { active: true });
  });

  it('SEC-7 DB 행에는 따로 권한을 줄 수 없다', async () => {
    const s = await login(h, 'park.minsu');
    const db = (await s.api('POST', '/databases', { private: true, title: '부여 DB' })).body
      .database.id;
    const row = (await s.api('POST', `/databases/${db}/rows`, {})).body.row.id;
    const r = await s.api('POST', `/pages/${row}/grants`, {
      subjectType: 'workspace',
      role: 'view',
    });
    expect(r.status).toBe(400);
  });

  it('SEC-8 쓰기 경로 공통 한도 (공유 부여 분당 60 → 429)', async () => {
    const s = await login(h, 'park.minsu');
    const pid = (await s.api('POST', '/pages', { private: true, title: '한도' })).body.page.id;
    await h.conn.redis.set(`rl:share:${s.userId}`, 60, 'EX', 60);
    const r = await s.api('POST', `/pages/${pid}/grants`, {
      subjectType: 'workspace',
      role: 'view',
    });
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    // 권한이 없는 페이지는 한도보다 404가 먼저
    expect(
      (await s.api('POST', `/pages/${hidden}/grants`, { subjectType: 'workspace', role: 'view' }))
        .status,
    ).toBe(404);
  });

  it('SEC-9 볼 수 없는 부모 기준 상속 미리보기는 근사값', async () => {
    const owner = await login(h, 'lim.junho');
    const child = (await owner.api('POST', '/pages', { parentId: hidden, title: '상속 끊은 하위' }))
      .body.page.id;
    expect((await owner.api('PUT', `/pages/${child}/inherit`, { inherit: false })).status).toBe(
      200,
    );
    expect(
      (
        await owner.api('POST', `/pages/${child}/grants`, {
          subjectType: 'user',
          subjectId: attacker.userId,
          role: 'full',
        })
      ).status,
    ).toBe(200);
    const r = await attacker.api('GET', `/pages/${child}/inherit-preview?inherit=true`);
    expect(r.status).toBe(200);
    expect(r.body.approximate).toBe(true);
    expect(r.body.gainedViewers % 10).toBe(0);
  });
});

describe('M3 디자인 검토 계약 추가', () => {
  it('VRF-03 홈 reviewsDue에 status(due_soon|expired), 검색 결과에 verification, 복원 상태 메시지에 버전 시각·이름', async () => {
    const s = await login(h, 'kwon.nari');
    const a = (await s.api('POST', '/pages', { private: true, title: '검증만료문서' })).body.page
      .id;
    const b = (await s.api('POST', '/pages', { private: true, title: '검증임박문서' })).body.page
      .id;
    for (const p of [a, b])
      expect((await s.api('PUT', `/pages/${p}/verification`, { expiresInMonths: 1 })).status).toBe(
        200,
      );
    await q(
      `UPDATE page_verifications SET expires_at = now() - interval '1 day' WHERE page_id = $1`,
      [a],
    );
    await q(
      `UPDATE page_verifications SET expires_at = now() + interval '3 days' WHERE page_id = $1`,
      [b],
    );
    const home = await s.api('GET', '/home');
    const st = Object.fromEntries(home.body.reviewsDue.map((r: any) => [r.page.id, r.status]));
    expect(st[a]).toBe('expired');
    expect(st[b]).toBe('due_soon');
    // 검색 결과 verification
    await until(
      async () => {
        const r = await s.api('POST', '/search', { q: '검증임박문서' });
        return r.body.items?.some((i: any) => i.page.id === b);
      },
      5_000,
      'search',
    );
    const r = await s.api('POST', '/search', { q: '검증임박문서' });
    const item = r.body.items.find((i: any) => i.page.id === b);
    expect(item.verification).toMatchObject({ modifiedAfter: false });
    expect(item.verification.expiresAt).toBeTruthy();
    // 복원 상태 메시지
    const vid = uuidv7();
    const state = (await q('SELECT ydoc_state FROM page_documents WHERE page_id = $1', [a])).rows[0]
      .ydoc_state;
    await q(
      `INSERT INTO page_versions (id, page_id, workspace_id, ydoc_state, content_json, title, content_hash, editors, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, '옛 제목', 'z', ARRAY[$6]::uuid[], 'manual', '2026-12-01T00:00:00Z')`,
      [
        vid,
        a,
        ws,
        state,
        JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }),
        s.userId,
      ],
    );
    const d = await openDoc(h, s, a);
    expect((await s.api('POST', `/versions/${vid}/restore`)).status).toBe(200);
    await until(() => d.stateless.some((m) => m.type === 'restored'), 5_000, 'restored');
    expect(d.stateless.find((m) => m.type === 'restored')).toMatchObject({
      versionId: vid,
      actorId: s.userId,
      actorName: '권나리',
      versionCreatedAt: '2026-12-01T00:00:00.000Z',
    });
    d.destroy();
  });
});
