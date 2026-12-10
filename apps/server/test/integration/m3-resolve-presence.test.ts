import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7 } from 'uuidv7';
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
let park: Session; // 생산관리 소유자 (full)
let choi: Session; // 생산관리 멤버 (edit)
let kang: Session; // 공개 비멤버 (view), IT 보안 비멤버

beforeAll(async () => {
  h = await startHarness({ collabDebounceMs: 150 });
  [park, choi, kang] = (await Promise.all(
    ['park.minsu', 'choi.jiwon', 'kang.dongwook'].map((u) => login(h, u)),
  )) as [Session, Session, Session];
}, 240_000);
afterAll(async () => h?.close());
beforeEach(() => clearRateLimits(h));

describe('LINK-01 VER-04 링크 대상 해석', () => {
  it('VER-04 휴지통 링크는 볼 수 있던 사람에게만 trashed, full이면 canRestore, 나머지는 inaccessible', async () => {
    const trashed = await pageId(h, '12월 1주차 회의');
    const visible = await pageId(h, '불량 유형');
    const hidden = await pageId(h, '보안 정책');
    expect((await park.api('DELETE', `/pages/${trashed}`)).status).toBe(200);
    const missing = uuidv7();
    const ids = [visible, trashed, hidden, missing];
    const k = await kang.api('POST', '/pages/resolve', { ids });
    expect(k.status).toBe(200);
    expect(k.body.items).toEqual([
      {
        id: visible,
        state: 'visible',
        title: '불량 유형',
        icon: { type: 'emoji', value: '⚠️' },
        kind: 'page',
      },
      {
        id: trashed,
        state: 'trashed',
        title: '12월 1주차 회의',
        icon: { type: 'emoji', value: '📝' },
        kind: 'page',
        canRestore: false,
      },
      { id: hidden, state: 'inaccessible' },
      { id: missing, state: 'inaccessible' },
    ]);
    // 볼 수 없는 페이지와 없는 페이지는 구별되지 않는다
    expect(k.body.items[2]).toEqual({ ...k.body.items[3], id: hidden });
    const p = await park.api('POST', '/pages/resolve', { ids: [trashed] });
    expect(p.body.items[0]).toMatchObject({ state: 'trashed', canRestore: true });
    // full이면 휴지통 화면(배너 + 읽기 전용)을 연다, 그 외는 404
    expect((await park.api('GET', `/trash/${trashed}`)).status).toBe(200);
    expect((await kang.api('GET', `/trash/${trashed}`)).status).toBe(404);
    // 영구 삭제되면 inaccessible
    expect((await park.api('DELETE', `/trash/${trashed}`)).status).toBe(200);
    expect((await park.api('POST', '/pages/resolve', { ids: [trashed] })).body.items[0]).toEqual({
      id: trashed,
      state: 'inaccessible',
    });
    expect((await kang.api('POST', '/pages/resolve', { ids: [] })).status).toBe(400);
  });
});

describe('COL-02 보기 권한자 프레즌스', () => {
  it('COL-02 읽기 전용 연결의 awareness는 user만 다른 클라이언트에 전달된다 (커서 없음)', async () => {
    const pid = await pageId(h, '품질 관리 매뉴얼');
    const editor = await openDoc(h, choi, pid);
    const viewer = await openDoc(h, kang, pid);
    expect(viewer.readOnly).toBe(true);
    const aw = viewer.provider.awareness!;
    aw.setLocalState({
      user: { id: 'fake', name: '가짜', color: '#123456' },
      cursor: { anchor: 'a', head: 'b' },
    });
    const vid = aw.clientID;
    await until(() => editor.provider.awareness!.getStates().has(vid), 5000, 'awareness');
    const st = editor.provider.awareness!.getStates().get(vid) as Record<string, unknown>;
    expect(st.cursor).toBeUndefined();
    expect(st.user).toMatchObject({ id: kang.userId, name: '강동욱', color: '#123456' });
    // 편집자의 커서는 그대로 전달된다
    editor.provider.awareness!.setLocalState({
      user: { name: 'x' },
      cursor: { anchor: 'c', head: 'd' },
    });
    const eid = editor.provider.awareness!.clientID;
    await until(
      () =>
        !!(viewer.provider.awareness!.getStates().get(eid) as { cursor?: unknown } | undefined)
          ?.cursor,
      5000,
      'editor cursor',
    );
    editor.destroy();
    viewer.destroy();
  });
});
