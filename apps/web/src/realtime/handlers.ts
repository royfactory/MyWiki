import type {
  BootstrapResponse,
  EventData,
  EventFrame,
  FavoriteItem,
  PageDto,
} from '@libro/shared';
import { isEventType } from '@libro/shared';
import type { QueryClient } from '@tanstack/react-query';
import { qk } from '../api/keys';
import { findComment, upsertComment, upsertThread } from '../api/comments';
import { announce } from '../lib/announcer';
import { useSession } from '../stores/session';
import { patchList, upsertNotification } from '../api/notifications';
import { patchPageEverywhere, removeFromTrees, upsertTreeItem } from '../api/tree-cache';
import { notificationText } from '../features/notifications/NotificationList';
import { t } from '../i18n';
import { notifyDesktop } from '../lib/platform/desktop';
import {
  applyRowOrder,
  applySchemaChange,
  ensureRowUsers,
  insertRows,
  patchRowValues,
  removeRows,
} from '../api/databases';
import { applyJobEvent } from '../lib/jobs';
import { applyIoJobEvent } from '../api/io';

// 이벤트 → TanStack Query 캐시 반영 (04 §10.3). 같은 이벤트를 두 번 받아도 결과가 같게(seq 필터 + 집합 연산·upsert)

function activityTargets(ev: EventFrame): string[] {
  switch (ev.type) {
    case 'page.updated': {
      const d = ev.data as EventData<'page.updated'>;
      return 'locked' in d.changes ? [d.pageId] : [];
    }
    case 'page.moved':
      return [(ev.data as EventData<'page.moved'>).pageId];
    case 'verification.changed':
      return [(ev.data as EventData<'verification.changed'>).pageId];
    case 'page.trashed':
      return [(ev.data as EventData<'page.trashed'>).rootId];
    case 'page.restored':
      return (ev.data as EventData<'page.restored'>).pageIds;
    case 'page.access_changed':
      return (ev.data as EventData<'page.access_changed'>).pageIds;
    default:
      return [];
  }
}

export function applyEvent(qc: QueryClient, ev: EventFrame) {
  if (!isEventType(ev.type)) return;
  const patchBoot = (fn: (b: BootstrapResponse) => BootstrapResponse) =>
    qc.setQueryData<BootstrapResponse>(qk.bootstrap, (b) => (b ? fn(b) : b));
  const removePages = (ids: string[]) => {
    const set = new Set(ids);
    removeFromTrees(qc, set);
    qc.setQueryData<FavoriteItem[]>(qk.favorites, (f) => f?.filter((x) => !set.has(x.pageId)));
    patchBoot((b) => ({ ...b, favorites: b.favorites.filter((f) => !set.has(f.pageId)) }));
    for (const id of ids) void qc.invalidateQueries({ queryKey: qk.page(id) });
  };
  // VRF-01 활동 기록에 남는 변화(검증·잠금·이동·권한·복원·휴지통)는 그 페이지의 활동 목록을 다시 받는다 (무효화라 몇 번 와도 같다)
  for (const id of activityTargets(ev))
    void qc.invalidateQueries({ queryKey: qk.pageActivity(id) });
  switch (ev.type) {
    case 'page.created': {
      const d = ev.data as EventData<'page.created'>;
      upsertTreeItem(qc, d.page);
      return;
    }
    case 'page.updated': {
      const d = ev.data as EventData<'page.updated'>;
      patchPageEverywhere(qc, d.pageId, {
        ...(d.changes.title !== undefined ? { title: d.changes.title } : {}),
        ...(d.changes.icon !== undefined ? { icon: d.changes.icon } : {}),
        ...(d.changes.locked !== undefined ? { locked: d.changes.locked } : {}),
      });
      patchBoot((b) => ({
        ...b,
        favorites: b.favorites.map((f) =>
          f.pageId === d.pageId
            ? {
                ...f,
                ...(d.changes.title !== undefined ? { title: d.changes.title } : {}),
                ...(d.changes.icon !== undefined ? { icon: d.changes.icon } : {}),
              }
            : f,
        ),
      }));
      // 표시 설정·잠금·커버는 페이지 메타를 다시 받는다 (잠금은 편집 가능 여부도 바뀐다)
      const { title: _t, icon: _i, ...rest } = d.changes;
      if (Object.keys(rest).length) {
        qc.setQueryData<PageDto>(qk.page(d.pageId), (p) =>
          p ? ({ ...p, ...stripLocked(rest) } as PageDto) : p,
        );
        if ('locked' in rest) void qc.invalidateQueries({ queryKey: qk.page(d.pageId) });
      }
      return;
    }
    case 'page.moved': {
      const d = ev.data as EventData<'page.moved'>;
      upsertTreeItem(qc, d.page);
      void qc.invalidateQueries({ queryKey: qk.page(d.pageId) });
      return;
    }
    case 'page.trashed': {
      // 데이터는 루트만 온다: 루트를 빼면 하위는 트리에서 보이지 않는다. 즐겨찾기·열린 페이지는 다시 받는다
      removePages([(ev.data as EventData<'page.trashed'>).rootId]);
      void qc.invalidateQueries({ queryKey: qk.favorites });
      void qc.invalidateQueries({ queryKey: qk.pageAll });
      return;
    }
    case 'page.removed_from_tree': {
      // 보안 검토 H1: 이동 후 이전 위치에서만 보이던 사람 → 트리에서 그 항목만 뺀다(제목·새 위치는 오지 않는다)
      removeFromTrees(qc, [(ev.data as EventData<'page.removed_from_tree'>).pageId]);
      return;
    }
    case 'page.purged': {
      const ids = (ev.data as EventData<'page.purged'>).pageIds;
      removePages(ids);
      void qc.invalidateQueries({ queryKey: qk.trashAll });
      for (const id of ids) qc.removeQueries({ queryKey: qk.trashPage(id) });
      return;
    }
    case 'page.restored': {
      const d = ev.data as EventData<'page.restored'>;
      upsertTreeItem(qc, d.page);
      void qc.invalidateQueries({ queryKey: qk.trashAll });
      for (const id of d.pageIds) {
        qc.removeQueries({ queryKey: qk.trashPage(id) });
        qc.removeQueries({ queryKey: qk.pageRef(id) });
        void qc.invalidateQueries({ queryKey: qk.page(id) });
      }
      return;
    }
    case 'page.access_changed': {
      const d = ev.data as EventData<'page.access_changed'>;
      void qc.invalidateQueries({ queryKey: qk.treeAll });
      void qc.invalidateQueries({ queryKey: qk.sharedWithMe });
      void qc.invalidateQueries({ queryKey: qk.favorites });
      for (const id of d.pageIds) {
        void qc.invalidateQueries({ queryKey: qk.page(id) });
        void qc.invalidateQueries({ queryKey: qk.access(id) });
        void qc.invalidateQueries({ queryKey: qk.pageRef(id) });
      }
      return;
    }
    case 'verification.changed': {
      // VRF-01 배지를 바로 바꾼다 (같은 값을 두 번 받아도 같다)
      const d = ev.data as EventData<'verification.changed'>;
      qc.setQueryData<PageDto>(qk.page(d.pageId), (p) =>
        p ? { ...p, verification: d.verification } : p,
      );
      void qc.invalidateQueries({ queryKey: qk.verificationsAll });
      return;
    }
    case 'page.content_saved': {
      void qc.invalidateQueries({
        queryKey: qk.pageInfo((ev.data as EventData<'page.content_saved'>).pageId),
      });
      return;
    }
    case 'teamspace.created':
    case 'teamspace.updated':
    case 'teamspace.member_changed': {
      const d = ev.data as { teamspaceId: string };
      void qc.invalidateQueries({ queryKey: qk.bootstrap });
      void qc.invalidateQueries({ queryKey: qk.teamspacesAll });
      if (ev.type === 'teamspace.member_changed')
        void qc.invalidateQueries({ queryKey: qk.members(d.teamspaceId) });
      return;
    }
    case 'notification.created': {
      const n = (ev.data as EventData<'notification.created'>).notification;
      const fresh = upsertNotification(qc, n);
      // 목록을 아직 받지 않아 묶인 알림인지 모르면 서버 수로 맞춘다(두 번 받아도 같은 값)
      if (fresh === 'unknown') void qc.invalidateQueries({ queryKey: qk.unread });
      if (fresh === 'new') {
        qc.setQueryData<number>(qk.unread, (c) => (c ?? 0) + 1);
        announce('notification');
        // NOTI-04 데스크톱 앱이면 OS 알림 (브라우저는 탭 제목 숫자만)
        notifyDesktop(n, {
          title: notificationText(n),
          pageTitle: n.accessible ? n.page?.title || t('page.untitled') : t('noti.inaccessible'),
        });
      }
      return;
    }
    case 'notification.read': {
      const d = ev.data as EventData<'notification.read'>;
      const ids = new Set(d.ids);
      const now = new Date().toISOString();
      patchList(qc, (x) => (!x.readAt && (d.all || ids.has(x.id)) ? { ...x, readAt: now } : x));
      if (d.unreadCount !== undefined) qc.setQueryData(qk.unread, d.unreadCount);
      else if (d.all) qc.setQueryData(qk.unread, 0);
      else void qc.invalidateQueries({ queryKey: qk.unread });
      return;
    }
    case 'comment.created': {
      const d = ev.data as EventData<'comment.created'>;
      const isNew = !findComment(qc, d.comment.pageId, d.comment.id);
      if (isNew && d.comment.author?.id !== useSession.getState().me?.id) announce('comment');
      upsertComment(qc, d.comment, d.thread);
      return;
    }
    case 'comment.updated':
    case 'comment.deleted': {
      const d = ev.data as EventData<'comment.updated'>;
      upsertComment(qc, d.comment);
      return;
    }
    // M4 DB (DB 페이지를 sub한 연결만). 값은 서버 순서대로 덮는다(LWW) — 같은 이벤트를 두 번 받아도 같다
    case 'db.schema_changed': {
      applySchemaChange(qc, ev.data as EventData<'db.schema_changed'>);
      return;
    }
    case 'db.row_created': {
      const d = ev.data as EventData<'db.row_created'>;
      insertRows(qc, d.dbId, d.rows);
      ensureRowUsers(qc, d.dbId, d.rows);
      return;
    }
    case 'db.row_updated': {
      const d = ev.data as EventData<'db.row_updated'>;
      patchRowValues(qc, d.dbId, d.rowIds, d.changes, {
        updatedAt: d.updatedAt,
        updatedBy: d.updatedBy,
      });
      if (d.order) applyRowOrder(qc, d.dbId, d.order);
      return;
    }
    case 'db.rows_deleted': {
      const d = ev.data as EventData<'db.rows_deleted'>;
      removeRows(qc, d.dbId, d.rowIds);
      return;
    }
    case 'job.progress':
    case 'job.completed': {
      applyJobEvent(ev.type, ev.data);
      // IO-06 가져오기·내보내기 작업 캐시
      applyIoJobEvent(qc, ev.type, ev.data);
      return;
    }
    case 'thread.resolved':
    case 'thread.reopened': {
      upsertThread(qc, (ev.data as EventData<'thread.resolved'>).thread);
      return;
    }
    default:
      return;
  }
}

/** 이벤트의 locked는 boolean, 페이지 메타의 locked는 {at, by} → 다시 받아서 채운다 */
function stripLocked(o: Record<string, unknown>) {
  const { locked: _l, ...rest } = o;
  return rest;
}
