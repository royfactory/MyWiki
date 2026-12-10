import type {
  DatabaseDto,
  DbPropertyDto,
  DbViewDto,
  RowDto,
  UserRef,
  ViewConfig,
} from '@libro/shared';
import { Button, cn, IconButton, Menu, Select, useToast, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, MoreHorizontal, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  flattenRows,
  moveRow,
  replaceRow,
  rowsKey,
  useRows,
  type RowsData,
} from '../../api/databases';
import { errorText, t } from '../../i18n';
import { composing } from '../../lib/keys';
import { CellView } from './CellView';
import {
  BOARD_GROUP_TYPES,
  cellValue,
  groupKeyToValue,
  isEmptyValue,
  options,
  typeLabel,
} from './format';
import { NewRowButton } from './RowTemplates';
import { groupLabel } from './TableView';
import { useDbActions } from './useDbActions';

// DB-04 보드 보기 (06 §5.6): 열 272px·간격 12px, 머리 태그 + 개수 + … +, 카드(bg.canvas, 1px border, 모서리 8px,
// 패딩 10px 12px, 제목 14px 500 + 속성 12px, 호버 shadow.menu). 끌어서 다른 열(값 변경)·같은 열 순서(보기별 저장).
// 열 접기, "값 없음" 열, 개수. 키보드: 카드에서 ↑↓(같은 열)·←→(옆 열), Enter 열기, 카드 메뉴 "다른 열로 이동"

const NONE = '__none__';
const keyStr = (k: string | null) => k ?? NONE;

export interface BoardViewProps {
  db: DatabaseDto;
  view: DbViewDto;
  cfg: ViewConfig;
  overrides: ViewConfig | undefined;
  onConfig: (patch: Partial<ViewConfig>) => void;
  onOpenRow: (rowId: string, rowIds: string[]) => void;
  inline?: boolean;
}

interface Drop {
  key: string | null;
  /** 이 카드 앞 (null = 열 끝) */
  beforeId: string | null;
}

export function BoardView({
  db,
  view,
  cfg,
  overrides,
  onConfig,
  onOpenRow,
  inline,
}: BoardViewProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useDbActions(db);
  const groupProp = cfg.boardGroupProp
    ? db.properties.find((p) => p.id === cfg.boardGroupProp)
    : undefined;
  // 사람 열은 값에서 나온다 → 요약 조회(그룹별 개수)로 열 목록을 만든다
  const summary = useRows(db.id, view, {
    limit: 1,
    enabled: !!groupProp,
    ...(overrides ? { overrides } : {}),
  });
  const s = flattenRows(summary.data);
  const keys: (string | null)[] = useMemo(() => {
    if (!groupProp) return [];
    const fromOptions =
      groupProp.type === 'person'
        ? (s.groups ?? []).map((g) => g.key).filter((k): k is string => k !== null)
        : options(groupProp).map((o) => o.id);
    return [...fromOptions, null];
  }, [groupProp, s.groups]);
  const hidden = new Set(cfg.hiddenGroups ?? []);
  const collapsed = new Set(cfg.collapsedGroups ?? []);
  const shown = keys.filter((k) => !hidden.has(keyStr(k)));
  const hiddenKeys = keys.filter((k) => hidden.has(keyStr(k)));
  const [drop, setDrop] = useState<Drop | null>(null);
  const dragId = useRef<string | null>(null);
  const colRows = useRef(new Map<string, RowDto[]>());

  if (!groupProp) {
    const candidates = db.properties.filter((p) => BOARD_GROUP_TYPES.includes(p.type));
    return (
      <div className="flex flex-col items-start gap-2 py-6 text-sm text-secondary">
        <p>{candidates.length ? t('db.boardPickGroup') : t('db.boardNeedsGroup')}</p>
        {candidates.length > 0 && (
          <Select
            label={t('db.boardGroupBy')}
            value=""
            options={[
              { value: '', label: t('db.filterPick') },
              ...candidates.map((p) => ({
                value: p.id,
                label: `${p.name} · ${typeLabel(p.type)}`,
              })),
            ]}
            onChange={(e) => e.target.value && onConfig({ boardGroupProp: e.target.value })}
          />
        )}
      </div>
    );
  }

  const columnName = (k: string | null) =>
    k === null
      ? t('db.noValue')
      : groupProp.type === 'person'
        ? (s.users[k]?.name ?? t('db.unknownUser'))
        : (options(groupProp).find((o) => o.id === k)?.name ?? k);

  /** 카드 옮기기: 낙관적(두 열 캐시) → POST move-row → 실패하면 다시 받는다 */
  const move = async (
    rowId: string,
    from: string | null,
    to: string | null,
    beforeId: string | null,
  ) => {
    const fromKey = rowsKey(db.id, view, overrides, from);
    const toKey = rowsKey(db.id, view, overrides, to);
    const row = colRows.current.get(keyStr(from))?.find((r) => r.id === rowId);
    if (!row) return;
    const target = (colRows.current.get(keyStr(to)) ?? []).filter((r) => r.id !== rowId);
    const idx = beforeId ? target.findIndex((r) => r.id === beforeId) : -1;
    const afterRowId =
      idx > 0 ? target[idx - 1]!.id : idx === -1 ? (target.at(-1)?.id ?? null) : null;
    const moved: RowDto = {
      ...row,
      groupKey: to,
      values: (() => {
        const v = { ...row.values };
        const nv = groupKeyToValue(groupProp, to);
        if (isEmptyValue(nv)) delete v[groupProp.id];
        else v[groupProp.id] = nv!;
        return v;
      })(),
    };
    qc.setQueryData<RowsData>(fromKey, (d) =>
      d
        ? {
            ...d,
            pages: d.pages.map((p, i) => ({
              ...p,
              rows: p.rows.filter((r) => r.id !== rowId),
              ...(i === 0 && from !== to ? { total: Math.max(0, p.total - 1) } : {}),
            })),
          }
        : d,
    );
    qc.setQueryData<RowsData>(toKey, (d) => {
      if (!d) return d;
      const pages = d.pages.map((p) => ({ ...p, rows: p.rows.filter((r) => r.id !== rowId) }));
      let placed = false;
      if (beforeId)
        for (const p of pages) {
          const i = p.rows.findIndex((r) => r.id === beforeId);
          if (i >= 0) {
            p.rows.splice(i, 0, moved);
            placed = true;
            break;
          }
        }
      if (!placed) pages.at(-1)!.rows.push(moved);
      if (from !== to) pages[0] = { ...pages[0]!, total: pages[0]!.total + 1 };
      return { ...d, pages };
    });
    try {
      const res = await moveRow(db.id, view.id, {
        rowId,
        groupKey: to,
        ...(beforeId ? { beforeRowId: beforeId } : afterRowId ? { afterRowId } : {}),
      });
      replaceRow(qc, db.id, res.row);
    } catch (e) {
      toast.show({ message: errorText(e), tone: 'danger' });
      void qc.invalidateQueries({ queryKey: fromKey });
      void qc.invalidateQueries({ queryKey: toKey });
    }
  };

  const onDropCol = (e: DragEvent, k: string | null) => {
    e.preventDefault();
    const id = dragId.current;
    const d = drop;
    dragId.current = null;
    setDrop(null);
    if (!id || !d) return;
    const from = [...colRows.current.entries()].find(([, rs]) => rs.some((r) => r.id === id))?.[0];
    if (from === undefined) return;
    if (d.beforeId === id) return;
    void move(id, from === NONE ? null : from, k, d.beforeId);
  };

  const toggle = (field: 'hiddenGroups' | 'collapsedGroups', k: string | null) => {
    const cur = cfg[field] ?? [];
    const key = keyStr(k);
    onConfig({ [field]: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] });
  };

  /** ←→ 옆 열의 같은 순번 카드로 */
  const focusCard = (colIdx: number, cardIdx: number) => {
    const col = document.querySelectorAll<HTMLElement>(`[data-board="${view.id}"] [data-col]`)[
      colIdx
    ];
    const cards = col?.querySelectorAll<HTMLElement>('[data-card]');
    if (!cards?.length) return;
    cards[Math.max(0, Math.min(cards.length - 1, cardIdx))]!.focus();
  };

  return (
    <div className={cn('overflow-x-auto pb-4', inline ? 'max-h-[560px]' : '')}>
      <div data-board={view.id} className="flex items-start gap-3">
        {shown.map((k, ci) =>
          collapsed.has(keyStr(k)) ? (
            <div
              key={keyStr(k)}
              data-col
              className="flex w-10 shrink-0 flex-col items-center gap-2 pt-1"
            >
              <IconButton
                size={28}
                label={t('db.columnExpand', { name: columnName(k) })}
                icon={<ChevronRight size={14} aria-hidden />}
                onClick={() => toggle('collapsedGroups', k)}
              />
              <span className="[writing-mode:vertical-rl] text-sm text-secondary">
                {columnName(k)}
              </span>
            </div>
          ) : (
            <BoardColumn
              key={keyStr(k)}
              db={db}
              view={view}
              cfg={cfg}
              overrides={overrides}
              groupProp={groupProp}
              groupKey={k}
              allKeys={shown}
              colIndex={ci}
              columnName={columnName}
              drop={drop}
              setDrop={setDrop}
              dragId={dragId}
              onRows={(rows) => colRows.current.set(keyStr(k), rows)}
              onDrop={(e) => onDropCol(e, k)}
              onCollapse={() => toggle('collapsedGroups', k)}
              onHide={() => toggle('hiddenGroups', k)}
              onMoveTo={(rowId, to) => void move(rowId, k, to, null)}
              onAdd={(templateId) =>
                void actions.addRow({
                  viewId: view.id,
                  groupKey: k,
                  ...(templateId !== undefined ? { templateId } : {}),
                })
              }
              onOpenRow={onOpenRow}
              focusCard={focusCard}
              users={s.users}
            />
          ),
        )}
        {hiddenKeys.length > 0 && (
          <Menu
            label={t('db.hiddenColumns', { count: hiddenKeys.length })}
            trigger={
              <Button size="sm" variant="ghost" className="shrink-0">
                {t('db.hiddenColumns', { count: hiddenKeys.length })}
              </Button>
            }
            items={hiddenKeys.map((k) => ({
              key: keyStr(k),
              label: t('db.showColumn', { name: columnName(k) }),
              onSelect: () => toggle('hiddenGroups', k),
            }))}
          />
        )}
      </div>
    </div>
  );
}

function BoardColumn({
  db,
  view,
  cfg,
  overrides,
  groupProp,
  groupKey,
  allKeys,
  colIndex,
  columnName,
  drop,
  setDrop,
  dragId,
  onRows,
  onDrop,
  onCollapse,
  onHide,
  onMoveTo,
  onAdd,
  onOpenRow,
  focusCard,
  users,
}: {
  db: DatabaseDto;
  view: DbViewDto;
  cfg: ViewConfig;
  overrides: ViewConfig | undefined;
  groupProp: DbPropertyDto;
  groupKey: string | null;
  allKeys: (string | null)[];
  colIndex: number;
  columnName: (k: string | null) => string;
  drop: Drop | null;
  setDrop: (d: Drop | null) => void;
  dragId: React.MutableRefObject<string | null>;
  onRows: (rows: RowDto[]) => void;
  onDrop: (e: DragEvent) => void;
  onCollapse: () => void;
  onHide: () => void;
  onMoveTo: (rowId: string, to: string | null) => void;
  onAdd: (templateId: string | null | undefined) => void;
  onOpenRow: (rowId: string, rowIds: string[]) => void;
  focusCard: (col: number, card: number) => void;
  users: Record<string, UserRef>;
}) {
  const q = useRows(db.id, view, { groupKey, limit: 50, ...(overrides ? { overrides } : {}) });
  const f = flattenRows(q.data);
  const allUsers = { ...users, ...f.users };
  useEffect(() => {
    onRows(f.rows);
  });
  const name = columnName(groupKey);
  const cardProps = (cfg.cardProps ?? [])
    .map((id) => db.properties.find((p) => p.id === id))
    .filter((p): p is DbPropertyDto => !!p && p.id !== groupProp.id);
  const isOver = drop && drop.key === groupKey;
  const dragH = useRef(64);
  const justDragged = useRef(0);
  const placeholder = (
    <li aria-hidden className="rounded-md bg-subtle" style={{ height: dragH.current }} />
  );
  const ids = f.rows.map((r) => r.id);
  const onCardKey = (e: KeyboardEvent<HTMLElement>, i: number, row: RowDto) => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusCard(colIndex, i + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusCard(colIndex, i - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      focusCard(colIndex + 1, i);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusCard(colIndex - 1, i);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onOpenRow(row.id, ids);
    }
  };
  return (
    <section
      data-col
      aria-label={t('db.columnLabel', { name, count: f.total })}
      onDragOver={(e) => {
        if (!dragId.current) return;
        e.preventDefault();
        if (!isOver || drop?.beforeId !== null) {
          // 카드 위가 아니면 열 끝
          if ((e.target as HTMLElement).closest('[data-card]')) return;
          setDrop({ key: groupKey, beforeId: null });
        }
      }}
      onDrop={onDrop}
      className="flex w-[272px] shrink-0 flex-col"
    >
      <header className="group/col flex h-9 items-center gap-1.5 px-1">
        {groupLabel(groupProp, groupKey, allUsers)}
        <span className="text-xs text-tertiary">{f.total}</span>
        <span className="flex-1" />
        <Menu
          label={t('db.columnMenu', { name })}
          trigger={
            <IconButton
              size={24}
              label={t('db.columnMenu', { name })}
              icon={<MoreHorizontal size={14} aria-hidden />}
            />
          }
          items={[
            { key: 'collapse', label: t('db.columnCollapse'), onSelect: onCollapse },
            { key: 'hide', label: t('db.columnHide'), onSelect: onHide },
          ]}
        />
        {db.canEdit && (
          <IconButton
            size={24}
            label={t('db.newCardIn', { name })}
            icon={<Plus size={14} aria-hidden />}
            onClick={() => onAdd(undefined)}
          />
        )}
      </header>
      <ul className={cn('flex min-h-12 flex-col gap-2 rounded-md p-0.5', isOver && 'bg-subtle/50')}>
        {f.rows.map((row, i) => (
          <FragmentWithDrop
            key={row.id}
            show={!!isOver && drop?.beforeId === row.id}
            placeholder={placeholder}
          >
            <li
              data-card
              tabIndex={0}
              draggable={db.canEdit}
              aria-label={row.title || t('page.untitled')}
              onDragStart={(e) => {
                dragId.current = row.id;
                dragH.current = (e.currentTarget as HTMLElement).offsetHeight;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', row.title);
              }}
              onDragEnd={() => {
                dragId.current = null;
                setDrop(null);
                justDragged.current = Date.now();
              }}
              onDragOver={(e) => {
                if (!dragId.current) return;
                e.preventDefault();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const before =
                  e.clientY < r.top + r.height / 2 ? row.id : (f.rows[i + 1]?.id ?? null);
                if (drop?.key !== groupKey || drop.beforeId !== before)
                  setDrop({ key: groupKey, beforeId: before });
              }}
              onKeyDown={(e) => onCardKey(e, i, row)}
              onClick={() => Date.now() - justDragged.current > 300 && onOpenRow(row.id, ids)}
              className={cn(
                'group/card relative cursor-pointer rounded-md border border-line bg-canvas px-3 py-2.5 hover:shadow-menu focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
                dragId.current === row.id && 'opacity-50',
              )}
            >
              <p className="truncate pr-6 text-sm font-medium">{row.title || t('page.untitled')}</p>
              {cardProps.length > 0 && (
                <div className="mt-1 flex flex-col gap-1 text-xs">
                  {cardProps.map((p) => {
                    const v = cellValue(row, p);
                    return isEmptyValue(v) && p.type !== 'checkbox' ? null : (
                      <div key={p.id} className="flex min-w-0 items-center">
                        <CellView prop={p} value={v} users={allUsers} />
                      </div>
                    );
                  })}
                </div>
              )}
              {/* 메뉴(포털)의 클릭·키도 React 트리로는 카드까지 올라온다 → 여기서 멈춘다 */}
              <div
                className="absolute top-1.5 right-1.5 opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <CardMenu
                  row={row}
                  db={db}
                  keys={allKeys.filter((k) => k !== groupKey)}
                  columnName={columnName}
                  onOpen={() => onOpenRow(row.id, ids)}
                  onMoveTo={(to) => onMoveTo(row.id, to)}
                />
              </div>
            </li>
          </FragmentWithDrop>
        ))}
        {isOver && drop?.beforeId === null && placeholder}
        {q.hasNextPage && (
          <li>
            <Button
              size="sm"
              variant="ghost"
              loading={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {t('db.loadMore')}
            </Button>
          </li>
        )}
      </ul>
      {db.canEdit && (
        <div className="mt-1 h-8">
          <NewRowButton db={db} variant="row" onCreate={onAdd} />
        </div>
      )}
    </section>
  );
}

function FragmentWithDrop({
  show,
  placeholder,
  children,
}: {
  show: boolean;
  placeholder: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <>
      {show && placeholder}
      {children}
    </>
  );
}

function CardMenu({
  row,
  db,
  keys,
  columnName,
  onOpen,
  onMoveTo,
}: {
  row: RowDto;
  db: DatabaseDto;
  keys: (string | null)[];
  columnName: (k: string | null) => string;
  onOpen: () => void;
  onMoveTo: (to: string | null) => void;
}) {
  const actions = useDbActions(db);
  const title = row.title || t('page.untitled');
  const items: MenuEntry[] = [
    { key: 'open', label: t('db.open'), onSelect: onOpen },
    ...(db.canEdit && keys.length
      ? ([
          { group: t('db.moveToColumn') },
          ...keys.map((k) => ({
            key: `to-${k ?? NONE}`,
            label: columnName(k),
            onSelect: () => onMoveTo(k),
          })),
        ] as MenuEntry[])
      : []),
    ...(db.canEdit
      ? ([
          'separator',
          {
            key: 'del',
            label: t('db.deleteRow'),
            tone: 'danger',
            onSelect: () => void actions.deleteRows([row.id]),
          },
        ] as MenuEntry[])
      : []),
  ];
  return (
    <Menu
      label={t('db.cardMenu', { title })}
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t('db.cardMenu', { title })}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="inline-flex size-6 items-center justify-center rounded-sm bg-canvas text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          <MoreHorizontal size={14} aria-hidden />
        </button>
      }
      items={items}
    />
  );
}
