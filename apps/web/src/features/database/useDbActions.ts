import type { CellValue, DatabaseDto, DbViewDto, RowDto, ViewConfig } from '@libro/shared';
import { useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import {
  bulkRows,
  createRow,
  ensureRowUsers,
  findRow,
  insertRows,
  patchRowValues,
  patchViewLocal,
  removeRows,
  replaceRow,
  updateValues,
  updateView,
} from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { useSession } from '../../stores/session';
import { FOCUS_RESEND_MS, sendCellFocus, useViewOverrides } from './store';

// DB-07 셀 쓰기(낙관적 → 실패하면 되돌리고 토스트), 행 추가·삭제, 보기 설정 저장(편집 미만은 임시)

export function useDbActions(db: DatabaseDto) {
  const qc = useQueryClient();
  const toast = useToast();
  const fail = useCallback(
    (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }),
    [toast],
  );

  /** 셀 값 (같은 셀은 서버가 받은 순서대로 마지막 쓰기가 이긴다) */
  const setCell = useCallback(
    async (rowId: string, propertyId: string, value: CellValue) => {
      const before = findRow(qc, db.id, rowId);
      const isTitle = db.properties.find((p) => p.id === propertyId)?.type === 'title';
      const prev: CellValue = before
        ? isTitle
          ? before.title
          : (before.values[propertyId] ?? null)
        : null;
      patchRowValues(qc, db.id, [rowId], { [propertyId]: value });
      try {
        const res = await updateValues(db.id, rowId, { [propertyId]: value });
        replaceRow(qc, db.id, res.row);
      } catch (e) {
        // 되돌림: 내 값이 아직 그대로일 때만 (그 사이 다른 사람 값이 왔으면 그 값을 둔다)
        const now = findRow(qc, db.id, rowId);
        if (now && JSON.stringify(now.values[propertyId] ?? null) === JSON.stringify(value)) {
          patchRowValues(qc, db.id, [rowId], { [propertyId]: prev });
        }
        fail(e);
      }
    },
    [qc, db.id, db.properties, fail],
  );

  /** 새 행 (TPL-03: templateId 없으면 기본 템플릿, null이면 빈 행) */
  const addRow = useCallback(
    async (opts: {
      viewId?: string;
      templateId?: string | null;
      groupKey?: string | null;
      afterRowId?: string;
      beforeRowId?: string;
      values?: Record<string, CellValue>;
      title?: string;
    }): Promise<RowDto | null> => {
      try {
        const res = await createRow(db.id, {
          ...(opts.viewId ? { viewId: opts.viewId } : {}),
          ...(opts.templateId !== undefined ? { templateId: opts.templateId } : {}),
          ...(opts.groupKey !== undefined ? { groupKey: opts.groupKey } : {}),
          ...(opts.afterRowId ? { afterRowId: opts.afterRowId } : {}),
          ...(opts.beforeRowId ? { beforeRowId: opts.beforeRowId } : {}),
          ...(opts.values ? { values: opts.values } : {}),
          ...(opts.title ? { title: opts.title } : {}),
        });
        insertRows(qc, db.id, [res.row], {
          ...(opts.afterRowId ? { afterRowId: opts.afterRowId } : {}),
          ...(opts.beforeRowId ? { beforeRowId: opts.beforeRowId } : {}),
        });
        // DB-06 옆 패널이 바로 쓰도록 행 조회 캐시를 채우고, 사람 값(템플릿 $me 등)의 이름을 넣는다
        qc.setQueryData(qk.dbRow(db.id, res.row.id), res.row);
        const me = useSession.getState().me;
        ensureRowUsers(
          qc,
          db.id,
          [res.row],
          me ? [{ id: me.id, name: me.name, avatarUrl: me.avatarUrl }] : [],
        );
        if (opts.groupKey !== undefined)
          void qc.invalidateQueries({ queryKey: qk.dbRowsOf(db.id) });
        qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) =>
          d ? { ...d, rowCount: d.rowCount + 1 } : d,
        );
        return res.row;
      } catch (e) {
        fail(e);
        return null;
      }
    },
    [qc, db.id, fail],
  );

  const deleteRows = useCallback(
    async (rowIds: string[]) => {
      try {
        const res = await bulkRows(db.id, { action: 'delete', rowIds });
        removeRows(qc, db.id, rowIds);
        toast.show({ message: t('db.rowsDeleted', { count: res.count }) });
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [qc, db.id, fail, toast],
  );

  const bulkUpdate = useCallback(
    async (rowIds: string[], values: Record<string, CellValue>) => {
      patchRowValues(qc, db.id, rowIds, values);
      try {
        const res = await bulkRows(db.id, { action: 'update', rowIds, values });
        toast.show({ message: t('db.rowsUpdated', { count: res.count }) });
      } catch (e) {
        void qc.invalidateQueries({ queryKey: qk.dbRowsOf(db.id) });
        fail(e);
      }
    },
    [qc, db.id, fail, toast],
  );

  /** 보기 설정: 편집 권한이 있으면 저장(모두에게 같다), 없으면 임시(overrides) */
  const setViewConfig = useCallback(
    async (view: DbViewDto, patch: Partial<ViewConfig>, opts: { temporary?: boolean } = {}) => {
      if (!db.canEdit || opts.temporary) {
        useViewOverrides.getState().set(view.id, patch);
        return;
      }
      const next = { ...view, config: { ...view.config, ...patch } };
      patchViewLocal(qc, db.id, next);
      try {
        const res = await updateView(db.id, view.id, { config: next.config });
        patchViewLocal(qc, db.id, res.view);
      } catch (e) {
        patchViewLocal(qc, db.id, view);
        fail(e);
      }
    },
    [qc, db.id, db.canEdit, fail],
  );

  return { setCell, addRow, deleteRows, bulkUpdate, setViewConfig, fail };
}

/** 편집 중인 셀을 같은 DB를 연 사람에게 알린다 (편집하는 동안 2초마다 다시, 받는 쪽 TTL 5초) */
export function useCellPresence(
  dbId: string,
  editing: { rowId: string; propertyId: string } | null,
) {
  const key = editing ? `${editing.rowId}:${editing.propertyId}` : '';
  const last = useRef('');
  useEffect(() => {
    if (!editing) {
      if (last.current) sendCellFocus(dbId, null);
      last.current = '';
      return;
    }
    const send = () => sendCellFocus(dbId, editing);
    send();
    last.current = key;
    const h = setInterval(send, FOCUS_RESEND_MS);
    return () => clearInterval(h);
    // key가 같으면 같은 셀 (editing 객체가 새로 만들어져도 다시 보내지 않는다)
  }, [dbId, key]);
  useEffect(() => () => void (last.current && sendCellFocus(dbId, null)), [dbId]);
}
