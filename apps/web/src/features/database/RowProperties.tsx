import type { CellValue, DatabaseDto, DbPropertyDto, RowDto } from '@libro/shared';
import { Skeleton } from '@libro/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  collectUsers,
  findRow,
  patchPropertyLocal,
  queryRows,
  updateProperty,
  useDatabase,
} from '../../api/databases';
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

/**
 * 행 값: 보기 캐시에 있으면 그것을, 없으면(행 페이지를 바로 연 경우) 첫 보기를 차례로 받아 찾는다.
 * 행 하나를 받는 API가 없다 (계약 부족으로 보고) — 최대 2,000행까지 찾는다
 */
export function useRowData(dbId: string | null, rowId: string, db: DatabaseDto | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.dbRow(dbId ?? '', rowId),
    enabled: !!dbId && !!db,
    initialData: () => (dbId ? findRow(qc, dbId, rowId) : undefined),
    queryFn: async ({ signal }) => {
      const view = db!.views[0];
      if (!view) return null;
      let cursor: string | null = null;
      for (let i = 0; i < 20; i++) {
        const page = await queryRows(
          dbId!,
          {
            viewId: view.id,
            limit: 100,
            overrides: { filter: null, sorts: [], groupBy: null },
            ...(cursor ? { cursor } : {}),
            withSummary: false,
          },
          signal,
        );
        const r = page.rows.find((x) => x.id === rowId);
        if (r) {
          qc.setQueryData(qk.dbRowUsers(dbId!, rowId), page.users);
          return r;
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      return null;
    },
    staleTime: 30_000,
  });
}

export function RowProperties({ dbId, rowId }: { dbId: string; rowId: string }) {
  const db = useDatabase(dbId).data;
  const row = useRowData(dbId, rowId, db);
  const qc = useQueryClient();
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
  const commit = (p: DbPropertyDto, v: CellValue) => {
    setEditing(null);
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
            <dt className="flex h-9 w-[160px] shrink-0 items-center gap-1.5 text-sm text-secondary">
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
                    onCancel={() => setEditing(null)}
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
              <button
                type="button"
                disabled={!editable}
                aria-label={`${p.name}: ${editable ? t('db.editValue') : ''}`}
                onClick={() =>
                  p.type === 'checkbox'
                    ? void actions.setCell(row.id, p.id, !(v === true))
                    : setEditing(p.id)
                }
                className="flex min-h-9 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-default disabled:hover:bg-transparent"
              >
                <CellView prop={p} value={v} users={users} wrap />
                {!editable && v === null && <span className="text-tertiary">—</span>}
                {editable && (v === null || v === undefined) && p.type !== 'checkbox' && (
                  <span className="text-placeholder">{t('db.empty')}</span>
                )}
              </button>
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
