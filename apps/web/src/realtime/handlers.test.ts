import type { BootstrapResponse } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { qk } from '../api/queries';
import { BOOTSTRAP } from '../test-utils';
import { applyEvent } from './handlers';

const ev = (type: string, data: unknown) => ({
  t: 'ev' as const,
  seq: 1,
  type,
  ws: BOOTSTRAP.workspace.id,
  at: '2026-12-10T00:00:00Z',
  data,
});

describe('이벤트 → 캐시 반영', () => {
  it('page.updated 제목이 즐겨찾기에 반영되고 두 번 받아도 같다', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.bootstrap, BOOTSTRAP);
    const e = ev('page.updated', {
      pageId: BOOTSTRAP.favorites[0]!.pageId,
      changes: { title: '새 제목' },
    });
    applyEvent(qc, e);
    applyEvent(qc, e);
    expect(qc.getQueryData<BootstrapResponse>(qk.bootstrap)!.favorites[0]!.title).toBe('새 제목');
  });
  it('page.trashed면 즐겨찾기에서 빠진다', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.bootstrap, BOOTSTRAP);
    applyEvent(
      qc,
      ev('page.trashed', {
        rootId: BOOTSTRAP.favorites[0]!.pageId,
        parentId: null,
        teamspaceId: null,
      }),
    );
    expect(qc.getQueryData<BootstrapResponse>(qk.bootstrap)!.favorites).toHaveLength(0);
  });
  it('NOTI-01 알림 수: 새 알림 +1, 같은 알림이 묶여 다시 와도 그대로, read면 서버 수로', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.unread, 3);
    qc.setQueryData(qk.notifications, {
      pages: [{ items: [], nextCursor: null, unreadCount: 3 }],
      pageParams: [null],
    });
    const n = {
      id: '0193b6a0-0000-7000-8000-000000000901',
      type: 'mention',
      accessible: true,
      pageId: null,
      page: null,
      threadId: null,
      commentId: null,
      actors: [],
      actorCount: 1,
      data: {},
      readAt: null,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    };
    applyEvent(qc, ev('notification.created', { notification: n }));
    expect(qc.getQueryData(qk.unread)).toBe(4);
    applyEvent(
      qc,
      ev('notification.created', {
        notification: { ...n, actorCount: 2, updatedAt: '2026-12-10T00:01:00Z' },
      }),
    );
    expect(qc.getQueryData(qk.unread)).toBe(4);
    applyEvent(qc, ev('notification.read', { ids: [n.id], unreadCount: 3 }));
    expect(qc.getQueryData(qk.unread)).toBe(3);
  });
  it('NOTI-01 목록을 받기 전에도 새 알림은 +1, 목록 없이 묶인 알림은 서버 수로 다시 받는다', async () => {
    const qc = new QueryClient();
    const fetches: number[] = [];
    qc.setQueryDefaults(qk.unread, {
      queryFn: () => {
        fetches.push(1);
        return 7;
      },
    });
    qc.setQueryData(qk.unread, 0);
    const n = {
      id: '0193b6a0-0000-7000-8000-000000000902',
      type: 'page_shared',
      accessible: true,
      pageId: null,
      page: null,
      threadId: null,
      commentId: null,
      actors: [],
      actorCount: 1,
      data: {},
      readAt: null,
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    };
    applyEvent(qc, ev('notification.created', { notification: n }));
    expect(qc.getQueryData(qk.unread)).toBe(1);
    expect(qc.getQueryState(qk.unread)!.isInvalidated).toBe(false);
    applyEvent(
      qc,
      ev('notification.created', { notification: { ...n, updatedAt: '2026-12-10T00:05:00Z' } }),
    );
    expect(qc.getQueryData(qk.unread)).toBe(1);
    expect(qc.getQueryState(qk.unread)!.isInvalidated).toBe(true);
  });
});
