import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/common/infra/logger.js';
import { createJobRunner } from '../../src/roles/worker.js';
import {
  clearRateLimits,
  login,
  pageId,
  startHarness,
  type Harness,
  type Session,
} from './harness.js';

// LINK-01 볼 수 없는 사람에게는 멘션 알림을 만들지 않는다 (문서·댓글 모두). 만든 뒤 권한을 잃으면 표시할 때 accessible=false

let h: Harness;
let lim: Session; // IT 보안 소유자
let han: Session; // IT 보안 멤버
let kang: Session; // IT 보안 비멤버
let worker: ReturnType<typeof createJobRunner>;

beforeAll(async () => {
  h = await startHarness();
  [lim, han, kang] = (await Promise.all(
    ['lim.junho', 'han.yuna', 'kang.dongwook'].map((u) => login(h, u)),
  )) as [Session, Session, Session];
  worker = createJobRunner({
    config: h.config,
    connections: h.conn,
    version: 't',
    logger: createLogger('worker', 'silent'),
  });
}, 240_000);
afterAll(async () => {
  await worker?.mail.close();
  await h?.close();
});
beforeEach(() => clearRateLimits(h));

const mentionsOf = async (uid: string, pid: string) =>
  (
    await h.conn.pool.query(
      `SELECT * FROM notifications WHERE user_id = $1 AND page_id = $2 AND type = 'mention'`,
      [uid, pid],
    )
  ).rows;
const body = (...ids: string[]) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '확인 ' },
        ...ids.map((id) => ({ type: 'mention', attrs: { kind: 'user', id, label: '' } })),
      ],
    },
  ],
});

describe('LINK-01 멘션 알림 권한', () => {
  it('LINK-01 댓글에서 볼 수 없는 사람을 멘션하면 그 사람에게는 알림이 없다', async () => {
    const pid = await pageId(h, '사고 대응 절차');
    expect(
      (
        await lim.api('POST', `/pages/${pid}/comments`, {
          kind: 'page',
          body: body(kang.userId, han.userId),
        })
      ).status,
    ).toBe(201);
    await worker.runner.runBatch(100);
    expect(await mentionsOf(kang.userId, pid)).toHaveLength(0);
    expect(await mentionsOf(han.userId, pid)).toHaveLength(1);
  });

  it('LINK-01 만든 뒤 페이지가 휴지통으로 가면 알림은 남지만 accessible=false (제목·요약 없음)', async () => {
    const pid = await pageId(h, '계정 관리');
    expect(
      (await lim.api('POST', `/pages/${pid}/comments`, { kind: 'page', body: body(han.userId) }))
        .status,
    ).toBe(201);
    await worker.runner.runBatch(100);
    expect(await mentionsOf(han.userId, pid)).toHaveLength(1);
    expect((await lim.api('DELETE', `/pages/${pid}`)).status).toBe(200);
    const list = await han.api('GET', '/notifications');
    const n = list.body.items.find((x: { pageId: string }) => x.pageId === pid);
    expect(n).toMatchObject({ accessible: false, pageState: 'trashed', page: null, data: {} });
    // 볼 수 없던 사람에게는 inaccessible (휴지통 여부를 드러내지 않는다)
    await h.conn.pool.query(
      `INSERT INTO notifications (id, workspace_id, user_id, type, page_id, group_key) VALUES (gen_random_uuid(), $1, $2, 'shared', $3, 'x')`,
      [h.workspaceId, kang.userId, pid],
    );
    const k = (await kang.api('GET', '/notifications')).body.items.find(
      (x: { pageId: string }) => x.pageId === pid,
    );
    expect(k.pageState).toBe('inaccessible');
  });
});
