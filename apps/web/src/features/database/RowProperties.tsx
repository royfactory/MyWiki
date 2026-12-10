import type { CellValue, DatabaseDto, DbPropertyDto, RowDto } from '@libro/shared';
import { Skeleton } from '@libro/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  collectUsers,
  fetchRow,
  findRow,
  patchPropertyLocal,
  updateProperty,
  useDatabase,
} from '../../api/databases';
import { ApiError } from '../../api/client';
import { qk } from '../../api/keys';
import { t } from '../../i18n';
import { subscribePages } from '../../realtime/useRealtimeConnection';
import { CellEditor } from './CellEditor';
import { CellView } from './CellView';
import { canEditProp, cellValue, TYPE_ICON } from './format';
import { useCellFocus } from './store';
import { useCellPresence, useDbActions } from './useDbActions';
import { useSession } from '../../stores/session';

// DB-06 행 페이지 위 속성 목록: 라벨 160px text.secondary + 값. 값을 누르면 셀 편집기(표와 같다)

/** 행 값: 보기 캐시에 있으면 그것을 먼저 보이고, GET /databases/:id/rows/:rowId로 받는다 (행 페이지를 바로 연 경우도) */
export function useRowData(dbId: string | null, rowId: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.dbRow(dbId ?? '', rowId),
    enabled: !!dbId,
    initialData: () => (dbId ? findRow(qc, dbId, rowId) : undefined),
    queryFn: async ({ signal }) => {
      try {
        const r = await fetchRow(dbId!, rowId, signal);
        qc.setQueryData(qk.dbRowUsers(dbId!, rowId), r.users);
        return r.row;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    staleTime: 30_000,
  });
}

export function RowProperties({ dbId, rowId }: { dbId: string; rowId: string }) {
  const db = useDatabase(dbId).data;
  const row = useRowData(dbId, rowId);
  const qc = useQueryClient();
  // 새 행의 사람 이름은 나중에 들어온다(ensureRowUsers) → 그 캐시를 구독해 다시 그린다
  useQuery({
    queryKey: qk.dbRowUsers(dbId, rowId),
    queryFn: async () => (await fetchRow(dbId, rowId)).users,
    enabled: false,
  });
  const users = collectUsers(qc, dbId);
  // 행 페이지만 연 경우에도 같은 DB의 실시간 이벤트를 받는다
  useEffect(() => subscribePages([dbId]), [dbId]);
  if (!db || row.isPending)
    return (
      <div className="flex flex-col gap-2 py-2" aria-busy="true">
        <Skeleton width="60%" />
        <Skeleton width="50%" />
      </div>
    );
  if (!row.data) return null;
  return <RowPropertyList db={db} row={row.data} users={users} />;
}

function RowPropertyList({
  db,
  row,
  users,
}: {
  db: DatabaseDto;
  row: RowDto;
  users: Record<string, { id: string; name: string; avatarUrl: string | null }>;
}) {
  const qc = useQueryClient();
  const me = useSession((s) => s.me);
  const actions = useDbActions(db);
  const [editing, setEditing] = useState<string | null>(null);
  useCellPresence(db.id, editing ? { rowId: row.id, propertyId: editing } : null);
  const others = useCellFocus((s) => s.byDb[db.id]);
  const props = db.properties.filter((p) => p.type !== 'title');
  // M8 편집을 끝내면 그 속성 버튼으로 돌아간다
  const backTo = (pid: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-row-prop="${row.id}:${pid}"]`)?.focus(),
    );
  const commit = (p: DbPropertyDto, v: CellValue) => {
    setEditing(null);
    backTo(p.id);
    if (JSON.stringify(cellValue(row, p) ?? null) !== JSON.stringify(v ?? null))
      void actions.setCell(row.id, p.id, v);
  };
  return (
    <dl aria-label={t('db.rowProperties')} className="flex flex-col py-2">
      {props.map((p) => {
        const Icon = TYPE_ICON[p.type];
        const v = cellValue(row, p);
        const editable = canEditProp(p, db.canEdit);
        const other = Object.values(others ?? {}).find(
          (f) => f.rowId === row.id && f.propertyId === p.id && f.userId !== me?.id,
        );
        return (
          <div key={p.id} className="flex min-h-9 items-start gap-2">
            <dt
              id={`rp-${row.id}-${p.id}`}
              className="flex h-9 w-40 shrink-0 items-center gap-1.5 text-ui-body text-secondary"
            >
              <Icon size={14} aria-hidden strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">{p.name}</span>
            </dt>
            <dd className="relative m-0 min-w-0 flex-1">
              {editing === p.id ? (
                <div className="absolute top-0 left-0 z-30 min-w-full">
                  <CellEditor
                    prop={p}
                    value={v}
                    users={users}
                    label={t('db.cellEditLabel', {
                      prop: p.name,
                      title: row.title || t('page.untitled'),
                    })}
                    onCommit={(val) => commit(p, val)}
                    onCancel={() => {
                      setEditing(null);
                      backTo(p.id);
                    }}
                    {...(db.canEdit
                      ? {
                          onCreateOption: async (o) => {
                            const res = await updateProperty(db.id, p.id, {
                              config: { ...p.config, options: [...(p.config.options ?? []), o] },
                            });
                            patchPropertyLocal(qc, db.id, res.property);
                          },
                        }
                      : {})}
                  />
                </div>
              ) : null}
              {editable ? (
                // H4 이름 = 속성 이름(dt) + 값(내용). 읽기 전용은 버튼이 아니라 글자
                <button
                  type="button"
                  data-row-prop={`${row.id}:${p.id}`}
                  aria-labelledby={`rp-${row.id}-${p.id} rv-${row.id}-${p.id}`}
                  aria-haspopup={p.type === 'checkbox' ? undefined : 'dialog'}
                  {...(p.type === 'checkbox' ? { 'aria-pressed': v === true } : {})}
                  onClick={() =>
                    p.type === 'checkbox'
                      ? void actions.setCell(row.id, p.id, !(v === true))
                      : setEditing(p.id)
                  }
                  className="flex min-h-9 w-full items-center rounded-sm px-2 text-left text-ui-body hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <span id={`rv-${row.id}-${p.id}`} className="min-w-0">
                    <CellView prop={p} value={v} users={users} wrap />
                    {(v === null || v === undefined) && p.type !== 'checkbox' && (
                      <span className="text-placeholder">{t('db.empty')}</span>
                    )}
                  </span>
                </button>
              ) : (
                <div className="flex min-h-9 w-full items-center px-2 text-ui-body">
                  <CellView prop={p} value={v} users={users} wrap />
                  {(v === null || v === undefined) && <span className="text-tertiary">—</span>}
                </div>
              )}
              {other && (
                <span className="text-ui-caption text-tertiary">
                  {t('db.cellEditingBy', { name: other.name })}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
