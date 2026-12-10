import type {
  CalcKind,
  CellValue,
  DatabaseDto,
  DbPropertyDto,
  DbViewDto,
  RowDto,
  UserRef,
  ViewConfig,
} from '@libro/shared';
import { Button, Checkbox, cn, Dialog, Menu, Popover, Select, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Maximize2, MoreHorizontal, Plus } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { patchPropertyLocal, updateProperty } from '../../api/databases';
import { t, type MessageKey } from '../../i18n';
import { composing } from '../../lib/keys';
import { useSession } from '../../stores/session';
import { CellEditor, type Move } from './CellEditor';
import { CellView, PersonChip, Tag } from './CellView';
import {
  canEditProp,
  cellValue,
  COLLAB_BG,
  COLLAB_OUTLINE,
  formatNumber,
  optionById,
  TYPE_ICON,
  type TagColor,
} from './format';
import { PropertyMenuBody } from './PropertyMenu';
import { QuickAddProperty } from './QuickAddProperty';
import { NewRowButton } from './RowTemplates';
import { useCellFocus } from './store';
import { useCellPresence, useDbActions } from './useDbActions';
import { visibleProps } from './ViewToolbar';
import { collabColorIndex } from '@libro/ui';

// DB-03 표 보기 (06 §5.6): 머리 34px sticky, 행 36px, 첫 열 고정 + 열기 버튼, 셀 키보드 이동(방향키·Enter·Esc·Tab),
// 열 폭·순서·숨김, 행 추가·위아래 삽입, 다중 선택 일괄 삭제·변경, 가상 스크롤(TanStack Virtual), 계산 행.
// 접근성: role=grid + aria-rowcount, 셀은 roving tabindex, 편집기 라벨 "속성 편집: 행 제목"

export const ROW_H = 36;
const HEAD_H = 34;
const GROUP_H = 40;
const SEL_W = 32;
const ADD_W = 40;
export const MIN_COL = 80;
const DEFAULT_COL = 200;
const TITLE_COL = 280;

export const colWidth = (p: DbPropertyDto, cfg: ViewConfig) =>
  Math.max(MIN_COL, cfg.propWidths?.[p.id] ?? (p.type === 'title' ? TITLE_COL : DEFAULT_COL));

type Item =
  | { kind: 'group'; key: string | null; count: number | null; collapsed: boolean }
  | { kind: 'row'; row: RowDto }
  | { kind: 'loader' };

export interface TableViewProps {
  db: DatabaseDto;
  view: DbViewDto;
  cfg: ViewConfig;
  rows: RowDto[];
  users: Record<string, UserRef>;
  total: number;
  groups: { key: string | null; count: number }[] | null;
  calcs: Record<string, number | null>;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  onConfig: (patch: Partial<ViewConfig>) => void;
  onOpenRow: (rowId: string) => void;
  /** 인라인 DB: 높이를 줄인다 */
  inline?: boolean;
}

const groupKeyStr = (k: string | null) => k ?? '__none__';

export function groupLabel(
  prop: DbPropertyDto | undefined,
  key: string | null,
  users: Record<string, UserRef>,
) {
  if (key === null || !prop)
    return <span className="text-sm text-tertiary">{t('db.noValue')}</span>;
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
    const o = optionById(prop, key);
    return o ? (
      <Tag name={o.name} color={o.color} dot={prop.type === 'status'} />
    ) : (
      <span className="text-sm">{key}</span>
    );
  }
  if (prop.type === 'checkbox')
    return <span className="text-sm">{key === 'true' ? t('db.checked') : t('db.unchecked')}</span>;
  return <PersonChip id={key} user={users[key]} />;
}

export function TableView(props: TableViewProps) {
  const {
    db,
    view,
    cfg,
    rows,
    users,
    total,
    groups,
    calcs,
    hasMore,
    loadingMore,
    loadMore,
    onConfig,
    onOpenRow,
    inline,
  } = props;
  const me = useSession((s) => s.me);
  const actions = useDbActions(db);
  const qc = useQueryClient();
  const cols = useMemo(() => visibleProps(db, cfg), [db, cfg]);
  const freeze = cfg.freezeFirst !== false;
  const groupProp = cfg.groupBy ? db.properties.find((p) => p.id === cfg.groupBy) : undefined;
  const collapsed = useMemo(() => new Set(cfg.collapsedGroups ?? []), [cfg.collapsedGroups]);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const width = (p: DbPropertyDto) => widths[p.id] ?? colWidth(p, cfg);

  // 화면에 그릴 줄 (그룹 머리 + 행 + 더 불러오기)
  const items: Item[] = useMemo(() => {
    const out: Item[] = [];
    let last: string | null | undefined = undefined;
    for (const r of rows) {
      if (groupProp) {
        const k = r.groupKey ?? null;
        if (k !== last) {
          last = k;
          out.push({
            kind: 'group',
            key: k,
            count: groups?.find((g) => g.key === k)?.count ?? null,
            collapsed: collapsed.has(groupKeyStr(k)),
          });
        }
        if (collapsed.has(groupKeyStr(k))) continue;
      }
      out.push({ kind: 'row', row: r });
    }
    if (hasMore) out.push({ kind: 'loader' });
    return out;
  }, [rows, groupProp, groups, collapsed, hasMore]);
  const rowItems = useMemo(
    () => items.filter((i): i is Extract<Item, { kind: 'row' }> => i.kind === 'row'),
    [items],
  );
  const rowIds = useMemo(() => rowItems.map((i) => i.row.id), [rowItems]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (items[i]?.kind === 'group' ? GROUP_H : ROW_H),
    overscan: 12,
    getItemKey: (i) => {
      const it = items[i];
      return it?.kind === 'row'
        ? it.row.id
        : it?.kind === 'group'
          ? `g:${groupKeyStr(it.key)}`
          : 'loader';
    },
    initialRect: { width: 1000, height: 600 },
    scrollPaddingStart: HEAD_H,
  });
  const vItems = virt.getVirtualItems();
  // 끝 근처에 오면 다음 100행
  const lastVisible = vItems.at(-1)?.index ?? 0;
  useEffect(() => {
    if (hasMore && !loadingMore && lastVisible >= items.length - 20) loadMore();
  }, [hasMore, loadingMore, lastVisible, items.length, loadMore]);

  // ── 선택 ──
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => {
    // 사라진 행은 선택에서 뺀다
    setSelected((s) => {
      const ids = new Set(rowIds);
      const n = new Set([...s].filter((x) => ids.has(x)));
      return n.size === s.size ? s : n;
    });
  }, [rowIds]);
  const toggleRow = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // ── 포커스·편집 ──
  const [active, setActive] = useState<{ rowId: string; col: number } | null>(null);
  const [editing, setEditing] = useState<{
    rowId: string;
    pid: string;
    initialText?: string;
  } | null>(null);
  const focusAfter = useRef(false);
  useCellPresence(db.id, editing ? { rowId: editing.rowId, propertyId: editing.pid } : null);
  const others = useCellFocus((s) => s.byDb[db.id]);
  const otherAt = useMemo(() => {
    const m = new Map<string, { name: string; userId: string }>();
    for (const f of Object.values(others ?? {}))
      if (f.userId !== me?.id) m.set(`${f.rowId}:${f.propertyId}`, f);
    return m;
  }, [others, me?.id]);

  const cellEl = (rowId: string, col: number) =>
    scrollRef.current?.querySelector<HTMLElement>(`[data-cell="${rowId}:${col}"]`) ?? null;
  useLayoutEffect(() => {
    if (!focusAfter.current || !active || editing) return;
    const el = cellEl(active.rowId, active.col);
    if (el) {
      focusAfter.current = false;
      el.focus({ preventScroll: true });
    }
  });
  const moveTo = (rowIdx: number, col: number) => {
    const r = rowItems[Math.max(0, Math.min(rowItems.length - 1, rowIdx))];
    if (!r) return;
    const c = Math.max(0, Math.min(cols.length - 1, col));
    focusAfter.current = true;
    setActive({ rowId: r.row.id, col: c });
    const idx = items.indexOf(r);
    if (idx >= 0) virt.scrollToIndex(idx, { align: 'auto' });
  };
  const posOf = (rowId: string) => rowItems.findIndex((r) => r.row.id === rowId);

  const startEdit = (row: RowDto, col: number, initialText?: string) => {
    const p = cols[col];
    if (!p || !canEditProp(p, db.canEdit)) return;
    if (p.type === 'checkbox') {
      void actions.setCell(row.id, p.id, !(cellValue(row, p) === true));
      return;
    }
    setActive({ rowId: row.id, col });
    setEditing({ rowId: row.id, pid: p.id, ...(initialText !== undefined ? { initialText } : {}) });
  };
  const commit = (row: RowDto, p: DbPropertyDto, value: CellValue, move: Move) => {
    const before = cellValue(row, p);
    setEditing(null);
    if (JSON.stringify(before ?? null) !== JSON.stringify(value ?? null))
      void actions.setCell(row.id, p.id, p.type === 'title' ? (value ?? '') : value);
    const i = posOf(row.id);
    const c = cols.indexOf(p);
    if (move === 'next') moveTo(c + 1 < cols.length ? i : i + 1, c + 1 < cols.length ? c + 1 : 0);
    else if (move === 'prev') moveTo(c > 0 ? i : i - 1, c > 0 ? c - 1 : cols.length - 1);
    else if (move === 'down') moveTo(i + 1 < rowItems.length ? i + 1 : i, c);
    else {
      focusAfter.current = true;
      setActive({ rowId: row.id, col: c });
    }
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (composing(e) || editing || !active) return;
    const target = e.target as HTMLElement;
    if (!target.dataset.cell) return;
    const i = posOf(active.rowId);
    const row = rowItems[i]?.row;
    if (!row) return;
    const c = active.col;
    const p = cols[c];
    const go = (r: number, cc: number) => {
      e.preventDefault();
      moveTo(r, cc);
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(i + 1, c);
      case 'ArrowUp':
        return go(i - 1, c);
      case 'ArrowRight':
        return go(i, c + 1);
      case 'ArrowLeft':
        return go(i, c - 1);
      case 'Home':
        return go(e.ctrlKey ? 0 : i, 0);
      case 'End':
        return go(e.ctrlKey ? rowItems.length - 1 : i, cols.length - 1);
      case 'PageDown':
        return go(i + 10, c);
      case 'PageUp':
        return go(i - 10, c);
      case 'Tab': {
        const atEnd = !e.shiftKey && c === cols.length - 1 && i === rowItems.length - 1;
        const atStart = e.shiftKey && c === 0 && i === 0;
        if (atEnd || atStart) return; // 표 밖으로
        return e.shiftKey
          ? go(c > 0 ? i : i - 1, c > 0 ? c - 1 : cols.length - 1)
          : go(c < cols.length - 1 ? i : i + 1, c < cols.length - 1 ? c + 1 : 0);
      }
      case 'Enter':
        e.preventDefault();
        if (e.shiftKey || e.altKey) onOpenRow(row.id);
        else startEdit(row, c);
        return;
      case 'F2':
        e.preventDefault();
        startEdit(row, c);
        return;
      case ' ':
        if (p?.type === 'checkbox') {
          e.preventDefault();
          startEdit(row, c);
        } else if (e.shiftKey) {
          e.preventDefault();
          toggleRow(row.id);
        }
        return;
      case 'Delete':
      case 'Backspace':
        if (p && canEditProp(p, db.canEdit) && p.type !== 'title') {
          e.preventDefault();
          void actions.setCell(row.id, p.id, null);
        }
        return;
      case 'Escape':
        if (selected.size) {
          e.preventDefault();
          setSelected(new Set());
        }
        return;
      default:
        // 글자를 치면 그 글자로 편집 시작 (텍스트·숫자·URL·선택)
        if (
          e.key.length === 1 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          p &&
          canEditProp(p, db.canEdit)
        ) {
          if (
            ['title', 'text', 'number', 'url', 'select', 'multi_select', 'status'].includes(p.type)
          ) {
            e.preventDefault();
            startEdit(row, c, e.key);
          }
        }
    }
  };

  // ── 열 폭·순서 ──
  const resizeStart = (p: DbPropertyDto, e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const start = width(p);
    const onMove = (ev: PointerEvent) =>
      setWidths((w) => ({
        ...w,
        [p.id]: Math.max(MIN_COL, Math.min(2000, Math.round(start + ev.clientX - startX))),
      }));
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const w = Math.max(MIN_COL, Math.min(2000, Math.round(start + ev.clientX - startX)));
      setWidths((x) => {
        const { [p.id]: _drop, ...rest } = x;
        return rest;
      });
      if (w !== start) onConfig({ propWidths: { ...(cfg.propWidths ?? {}), [p.id]: w } });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const resizeKey = (p: DbPropertyDto, e: KeyboardEvent) => {
    if (composing(e)) return;
    const d = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0;
    if (!d) return;
    e.preventDefault();
    onConfig({
      propWidths: {
        ...(cfg.propWidths ?? {}),
        [p.id]: Math.max(MIN_COL, Math.min(2000, width(p) + d)),
      },
    });
  };
  const nonTitleIds = cols.filter((p) => p.type !== 'title').map((p) => p.id);
  const moveCol = (p: DbPropertyDto, d: -1 | 1) => {
    const ids = [...nonTitleIds];
    const i = ids.indexOf(p.id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    onConfig({ visibleProps: ids });
  };
  const dragCol = useRef<string | null>(null);
  const onColDrop = (target: DbPropertyDto, e: DragEvent) => {
    const src = dragCol.current;
    dragCol.current = null;
    if (!src || src === target.id || target.type === 'title') return;
    e.preventDefault();
    const ids = nonTitleIds.filter((x) => x !== src);
    ids.splice(ids.indexOf(target.id), 0, src);
    onConfig({ visibleProps: ids });
  };
  const hide = (p: DbPropertyDto) =>
    onConfig({ visibleProps: nonTitleIds.filter((x) => x !== p.id) });

  const createOption = useCallback(
    async (p: DbPropertyDto, opt: { id: string; name: string; color: TagColor }) => {
      const res = await updateProperty(db.id, p.id, {
        config: { ...p.config, options: [...(p.config.options ?? []), opt] },
      });
      patchPropertyLocal(qc, db.id, res.property);
    },
    [db.id, qc],
  );

  const innerW = SEL_W + cols.reduce((s, p) => s + width(p), 0) + ADD_W;
  const firstW = cols[0] ? width(cols[0]) : 0;
  const allSelected = rowIds.length > 0 && rowIds.every((id) => selected.has(id));
  const sortOf = (p: DbPropertyDto) => cfg.sorts?.find((s) => s.propertyId === p.id)?.dir;
  const toggleGroup = (k: string | null) => {
    const key = groupKeyStr(k);
    const cur = cfg.collapsedGroups ?? [];
    onConfig({ collapsedGroups: cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key] });
  };

  const stickyCell = 'sticky z-[2] bg-canvas';
  return (
    <div className="flex flex-col">
      {selected.size > 0 && (
        <BulkBar
          db={db}
          count={selected.size}
          onClear={() => setSelected(new Set())}
          onDelete={async () => {
            if (await actions.deleteRows([...selected])) setSelected(new Set());
          }}
          onUpdate={(pid, v) => void actions.bulkUpdate([...selected], { [pid]: v })}
          users={users}
        />
      )}
      <div
        ref={scrollRef}
        className={cn(
          'relative overflow-auto border-t border-line',
          inline ? 'max-h-[480px]' : 'max-h-[calc(100dvh-240px)] min-h-[200px]',
        )}
      >
        <div
          role="grid"
          aria-label={t('db.tableLabel', { name: view.name })}
          aria-rowcount={total + 1}
          aria-colcount={cols.length}
          aria-multiselectable
          onKeyDown={onGridKey}
          style={{ width: innerW }}
          className="relative text-sm"
        >
          {/* 머리 34px, 고정 */}
          <div role="rowgroup" className="sticky top-0 z-10">
            <div
              role="row"
              aria-rowindex={1}
              className="flex border-b border-line bg-canvas"
              style={{ height: HEAD_H }}
            >
              <div
                className={cn(
                  'flex items-center justify-center',
                  freeze && cn(stickyCell, 'left-0'),
                )}
                style={{ width: SEL_W }}
              >
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={(v) => setSelected(v ? new Set(rowIds) : new Set())}
                  ariaLabel={t('db.selectAll')}
                />
              </div>
              {cols.map((p, c) => {
                const Icon = TYPE_ICON[p.type];
                const dir = sortOf(p);
                return (
                  <div
                    key={p.id}
                    role="columnheader"
                    aria-colindex={c + 1}
                    aria-sort={
                      dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined
                    }
                    onDragOver={(e) => dragCol.current && e.preventDefault()}
                    onDrop={(e) => onColDrop(p, e)}
                    className={cn(
                      'group/head relative flex shrink-0 items-center border-r border-line',
                      c === 0 && freeze && cn(stickyCell, 'z-[3]'),
                    )}
                    style={{ width: width(p), ...(c === 0 && freeze ? { left: SEL_W } : {}) }}
                  >
                    <HeaderMenu
                      db={db}
                      prop={p}
                      {...(p.type !== 'title'
                        ? { onHide: () => hide(p), onMove: (d: -1 | 1) => moveCol(p, d) }
                        : {})}
                      onSort={(d) =>
                        onConfig({
                          sorts: [
                            { propertyId: p.id, dir: d },
                            ...(cfg.sorts ?? []).filter((s) => s.propertyId !== p.id),
                          ].slice(0, 5),
                        })
                      }
                      trigger={
                        <button
                          type="button"
                          draggable
                          onDragStart={(e) => {
                            if (p.type === 'title') return e.preventDefault();
                            dragCol.current = p.id;
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-ui-body-sm font-semibold text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                        >
                          <Icon size={14} aria-hidden strokeWidth={1.75} className="shrink-0" />
                          <span className="truncate">{p.name}</span>
                          {p.converting && (
                            <span className="ml-auto text-xs font-normal text-tertiary">
                              {t('db.convertingShort')}
                            </span>
                          )}
                        </button>
                      }
                    />
                    {/* 리사이즈 핸들 4px (키보드: 방향키 ±16px) */}
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={t('db.resizeColumn', { name: p.name })}
                      aria-valuenow={width(p)}
                      aria-valuemin={MIN_COL}
                      aria-valuemax={2000}
                      tabIndex={0}
                      onPointerDown={(e) => resizeStart(p, e)}
                      onKeyDown={(e) => resizeKey(p, e)}
                      className="absolute top-0 -right-0.5 z-[4] h-full w-1 cursor-col-resize hover:bg-[var(--border-focus)] focus-visible:bg-[var(--border-focus)] focus-visible:outline-none"
                    />
                  </div>
                );
              })}
              <div className="flex items-center justify-center" style={{ width: ADD_W }}>
                {db.canEdit && <AddPropertyButton db={db} />}
              </div>
            </div>
          </div>
          {/* 본문 (가상 스크롤) */}
          <div role="rowgroup" className="relative" style={{ height: virt.getTotalSize() }}>
            {vItems.map((vi) => {
              const it = items[vi.index]!;
              const top = vi.start;
              if (it.kind === 'loader')
                return (
                  <div
                    key="loader"
                    role="row"
                    className="absolute left-0 flex items-center px-3 text-xs text-tertiary"
                    style={{ top, height: ROW_H, width: innerW }}
                  >
                    <div role="gridcell">{t('app.loading')}</div>
                  </div>
                );
              if (it.kind === 'group')
                return (
                  <div
                    key={vi.key}
                    role="row"
                    className="absolute left-0 flex items-center border-b border-line bg-canvas"
                    style={{ top, height: GROUP_H, width: innerW }}
                  >
                    <div
                      role="gridcell"
                      aria-colspan={cols.length}
                      className="sticky left-0 flex items-center gap-2 px-2"
                    >
                      <button
                        type="button"
                        aria-expanded={!it.collapsed}
                        aria-label={it.collapsed ? t('db.groupExpand') : t('db.groupCollapse')}
                        onClick={() => toggleGroup(it.key)}
                        className="inline-flex size-6 items-center justify-center rounded-sm text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                      >
                        <ChevronRight
                          size={14}
                          aria-hidden
                          className={cn('transition-transform', !it.collapsed && 'rotate-90')}
                        />
                      </button>
                      {groupLabel(groupProp, it.key, users)}
                      {it.count !== null && (
                        <span className="text-xs text-tertiary">{it.count}</span>
                      )}
                    </div>
                  </div>
                );
              const row = it.row;
              const rowIndex = rowItems.indexOf(it);
              const isSel = selected.has(row.id);
              return (
                <div
                  key={row.id}
                  role="row"
                  aria-rowindex={rowIndex + 2}
                  aria-selected={isSel}
                  className={cn(
                    'group/row absolute left-0 flex border-b border-line',
                    isSel ? 'bg-selection' : 'hover:bg-muted',
                  )}
                  style={{ top, height: ROW_H, width: innerW }}
                >
                  <div
                    className={cn(
                      'flex items-center justify-center',
                      freeze && 'sticky left-0 z-[2]',
                      freeze && (isSel ? 'bg-selection' : 'bg-canvas group-hover/row:bg-muted'),
                    )}
                    style={{ width: SEL_W }}
                  >
                    <span
                      className={cn(
                        isSel
                          ? ''
                          : 'opacity-0 group-hover/row:opacity-100 focus-within:opacity-100',
                      )}
                    >
                      <Checkbox
                        checked={isSel}
                        onCheckedChange={() => toggleRow(row.id)}
                        ariaLabel={t('db.selectRow', { title: row.title || t('page.untitled') })}
                      />
                    </span>
                  </div>
                  {cols.map((p, c) => {
                    const v = cellValue(row, p);
                    const isActive = active?.rowId === row.id && active.col === c;
                    const isEditing = editing?.rowId === row.id && editing.pid === p.id;
                    const other = otherAt.get(`${row.id}:${p.id}`);
                    const ci = other ? collabColorIndex(other.userId) - 1 : 0;
                    const title = row.title || t('page.untitled');
                    return (
                      <div
                        key={p.id}
                        role="gridcell"
                        aria-colindex={c + 1}
                        aria-readonly={!canEditProp(p, db.canEdit) || undefined}
                        aria-label={`${p.name}: ${row.title || t('page.untitled')}`}
                        data-cell={`${row.id}:${c}`}
                        tabIndex={isActive || (!active && rowIndex === 0 && c === 0) ? 0 : -1}
                        onClick={() => {
                          setActive({ rowId: row.id, col: c });
                        }}
                        onDoubleClick={() => startEdit(row, c)}
                        onFocus={() => !isActive && setActive({ rowId: row.id, col: c })}
                        className={cn(
                          'relative flex shrink-0 items-center border-r border-line px-2 outline-none',
                          p.type === 'number' && 'justify-end',
                          isActive && !isEditing && 'outline-2 -outline-offset-2 outline-focus',
                          other &&
                            !isEditing &&
                            cn('outline-2 -outline-offset-2', COLLAB_OUTLINE[ci]),
                          c === 0 &&
                            freeze &&
                            cn(
                              'sticky z-[1]',
                              isSel ? 'bg-selection' : 'bg-canvas group-hover/row:bg-muted',
                            ),
                        )}
                        style={{ width: width(p), ...(c === 0 && freeze ? { left: SEL_W } : {}) }}
                      >
                        <span
                          className={cn(
                            'min-w-0 flex-1',
                            p.type === 'number' && 'text-right',
                            p.type === 'title' && 'font-medium',
                          )}
                        >
                          {p.type === 'checkbox' ? (
                            <button
                              type="button"
                              tabIndex={-1}
                              disabled={!canEditProp(p, db.canEdit)}
                              aria-label={`${p.name}: ${title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEdit(row, c);
                              }}
                              className="flex items-center"
                            >
                              <CellView prop={p} value={v} users={users} />
                            </button>
                          ) : (
                            <CellView prop={p} value={v} users={users} />
                          )}
                        </span>
                        {p.type === 'title' && (
                          <span
                            className="ml-1 hidden shrink-0 items-center gap-0.5 group-hover/row:flex group-focus-within/row:flex"
                            onKeyDown={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenRow(row.id);
                              }}
                              className="inline-flex h-6 items-center gap-1 rounded-sm border border-line bg-canvas px-1.5 text-xs text-secondary hover:bg-muted"
                            >
                              <Maximize2 size={12} aria-hidden />
                              {t('db.open')}
                            </button>
                            <RowMenu
                              row={row}
                              db={db}
                              onOpen={() => onOpenRow(row.id)}
                              onInsert={async (where) => {
                                const r = await actions.addRow({
                                  viewId: view.id,
                                  ...(where === 'above'
                                    ? { beforeRowId: row.id }
                                    : { afterRowId: row.id }),
                                });
                                if (r)
                                  setTimeout(() => {
                                    const i = rowIds.indexOf(row.id) + (where === 'above' ? 0 : 1);
                                    moveTo(i, 0);
                                  }, 50);
                              }}
                              onDelete={() => void actions.deleteRows([row.id])}
                            />
                          </span>
                        )}
                        {other && !isEditing && (
                          <span
                            aria-hidden
                            className={cn(
                              'absolute -top-2 right-1 z-[5] rounded-xs rounded-br-none px-1.5 py-px text-ui-caption font-semibold text-on-brand',
                              COLLAB_BG[ci],
                            )}
                          >
                            {other.name}
                          </span>
                        )}
                        {other && (
                          <span className="sr-only">
                            {t('db.cellEditingBy', { name: other.name })}
                          </span>
                        )}
                        {isEditing && (
                          <div className="absolute top-0 left-0 z-30 min-w-full">
                            <CellEditor
                              prop={p}
                              value={v}
                              users={users}
                              label={t('db.cellEditLabel', { prop: p.name, title })}
                              {...(editing.initialText !== undefined
                                ? { initialText: editing.initialText }
                                : {})}
                              onCommit={(val, move) => commit(row, p, val, move)}
                              onCancel={() => {
                                setEditing(null);
                                focusAfter.current = true;
                                setActive({ rowId: row.id, col: c });
                              }}
                              {...(db.canEdit ? { onCreateOption: (o) => createOption(p, o) } : {})}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {/* + 새 행 36px */}
          {db.canEdit && (
            <div className="flex border-b border-line" style={{ height: ROW_H, width: innerW }}>
              <div className="sticky left-0 flex items-center" style={{ width: SEL_W + firstW }}>
                <NewRowButton
                  db={db}
                  variant="row"
                  onCreate={async (templateId) => {
                    const r = await actions.addRow({
                      viewId: view.id,
                      ...(templateId !== undefined ? { templateId } : {}),
                    });
                    if (r) setTimeout(() => moveTo(rowItems.length, 0), 100);
                  }}
                />
              </div>
            </div>
          )}
          {/* 계산 행 */}
          <div
            role="presentation"
            className="group/calc sticky bottom-0 z-10 flex border-t border-line bg-canvas text-ui-caption text-tertiary"
            style={{ height: ROW_H, width: innerW }}
          >
            <div style={{ width: SEL_W }} className={cn(freeze && 'sticky left-0 bg-canvas')} />
            {cols.map((p, c) => (
              <div
                key={p.id}
                className={cn(
                  'flex shrink-0 items-center justify-end px-2',
                  c === 0 && freeze && 'sticky z-[1] bg-canvas',
                )}
                style={{ width: width(p), ...(c === 0 && freeze ? { left: SEL_W } : {}) }}
              >
                <CalcCell
                  prop={p}
                  kind={cfg.calcs?.[p.id]}
                  value={calcs[p.id]}
                  total={total}
                  onChange={(k) => {
                    const next = { ...(cfg.calcs ?? {}) };
                    if (k) next[p.id] = k;
                    else delete next[p.id];
                    onConfig({ calcs: next });
                  }}
                />
              </div>
            ))}
          </div>
        </div>
        {!rows.length && !hasMore && (
          <p className="px-3 py-4 text-sm text-tertiary">{t('db.noRows')}</p>
        )}
      </div>
    </div>
  );
}

function HeaderMenu({
  db,
  prop,
  trigger,
  onSort,
  onHide,
  onMove,
}: {
  db: DatabaseDto;
  prop: DbPropertyDto;
  trigger: React.ReactNode;
  onSort: (d: 'asc' | 'desc') => void;
  onHide?: () => void;
  onMove?: (d: -1 | 1) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label={t('db.propertyMenu', { name: prop.name })}
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
    >
      <PropertyMenuBody
        db={db}
        prop={prop}
        onSort={onSort}
        {...(onHide ? { onHide } : {})}
        {...(onMove ? { onMove } : {})}
        onClose={() => setOpen(false)}
      />
    </Popover>
  );
}

function AddPropertyButton({ db }: { db: DatabaseDto }) {
  return (
    <Popover
      label={t('db.propertyAdd')}
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t('db.propertyAdd')}
          className="inline-flex size-7 items-center justify-center rounded-sm text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Plus size={15} aria-hidden />
        </button>
      }
    >
      <QuickAddProperty db={db} />
    </Popover>
  );
}

function RowMenu({
  row,
  db,
  onOpen,
  onInsert,
  onDelete,
}: {
  row: RowDto;
  db: DatabaseDto;
  onOpen: () => void;
  onInsert: (where: 'above' | 'below') => void;
  onDelete: () => void;
}) {
  const items: MenuEntry[] = [
    { key: 'open', label: t('db.open'), onSelect: onOpen },
    ...(db.canEdit
      ? ([
          { key: 'above', label: t('db.insertAbove'), onSelect: () => onInsert('above') },
          { key: 'below', label: t('db.insertBelow'), onSelect: () => onInsert('below') },
          'separator',
          { key: 'del', label: t('db.deleteRow'), tone: 'danger', onSelect: onDelete },
        ] as MenuEntry[])
      : []),
  ];
  return (
    <Menu
      label={t('db.rowMenu', { title: row.title || t('page.untitled') })}
      trigger={
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('db.rowMenu', { title: row.title || t('page.untitled') })}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex size-6 items-center justify-center rounded-sm border border-line bg-canvas text-secondary hover:bg-muted"
        >
          <MoreHorizontal size={13} aria-hidden />
        </button>
      }
      items={items}
    />
  );
}

const CALCS_ALL: CalcKind[] = ['count', 'empty', 'not_empty'];
const CALCS_NUM: CalcKind[] = ['sum', 'avg', 'min', 'max'];

function CalcCell({
  prop,
  kind,
  value,
  total,
  onChange,
}: {
  prop: DbPropertyDto;
  kind: CalcKind | undefined;
  value: number | null | undefined;
  total: number;
  onChange: (k: CalcKind | null) => void;
}) {
  const kinds = prop.type === 'number' ? [...CALCS_ALL, ...CALCS_NUM] : CALCS_ALL;
  const shown = kind === undefined ? null : kind === 'count' ? (value ?? total) : value;
  const fmt = (n: number | null | undefined) =>
    n === null || n === undefined
      ? '—'
      : ['sum', 'avg', 'min', 'max'].includes(kind ?? '')
        ? formatNumber(n, prop.config.format)
        : formatNumber(n, 'integer');
  return (
    <Menu
      label={t('db.calcMenu', { name: prop.name })}
      align="end"
      trigger={
        <button
          type="button"
          className="inline-flex h-6 max-w-full items-center gap-1 truncate rounded-sm px-1.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          {kind ? (
            <>
              <span>{t(`db.calc.${kind}` as MessageKey)}</span>
              <span className="font-semibold text-secondary tabular-nums">{fmt(shown)}</span>
            </>
          ) : (
            <span className="opacity-0 group-hover/calc:opacity-100 group-focus-within/calc:opacity-100">
              {t('db.calc')}
            </span>
          )}
        </button>
      }
      items={[
        { key: 'none', label: t('db.calc.none'), checked: !kind, onSelect: () => onChange(null) },
        ...kinds.map((k) => ({
          key: k,
          label: t(`db.calc.${k}` as MessageKey),
          checked: kind === k,
          onSelect: () => onChange(k),
        })),
      ]}
    />
  );
}

/** 다중 선택 일괄 동작: 삭제(휴지통) · 속성 일괄 변경 */
function BulkBar({
  db,
  count,
  onClear,
  onDelete,
  onUpdate,
  users,
}: {
  db: DatabaseDto;
  count: number;
  onClear: () => void;
  onDelete: () => Promise<void>;
  onUpdate: (pid: string, v: CellValue) => void;
  users: Record<string, UserRef>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState(false);
  const editable = db.properties.filter((p) => canEditProp(p, db.canEdit) && p.type !== 'title');
  const [pid, setPid] = useState(editable[0]?.id ?? '');
  const prop = editable.find((p) => p.id === pid);
  return (
    <div
      role="region"
      aria-label={t('db.bulkLabel')}
      className="flex h-9 items-center gap-2 px-1 text-sm"
    >
      <span aria-live="polite" className="font-semibold text-link">
        {t('db.selectedCount', { count })}
      </span>
      {db.canEdit && (
        <>
          <Popover
            label={t('db.bulkEdit')}
            open={open}
            onOpenChange={setOpen}
            trigger={<Button size="sm">{t('db.bulkEdit')}</Button>}
          >
            <div className="flex w-[300px] flex-col gap-2 p-3">
              <Select
                label={t('db.filterProperty')}
                value={pid}
                options={editable.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(e) => setPid(e.target.value)}
              />
              {prop &&
                (prop.type === 'checkbox' ? (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => (onUpdate(prop.id, true), setOpen(false))}>
                      {t('db.checked')}
                    </Button>
                    <Button size="sm" onClick={() => (onUpdate(prop.id, false), setOpen(false))}>
                      {t('db.unchecked')}
                    </Button>
                  </div>
                ) : (
                  <Fragment key={prop.id}>
                    <CellEditor
                      prop={prop}
                      value={null}
                      users={users}
                      label={t('db.bulkValue', { prop: prop.name })}
                      onCommit={(v) => {
                        onUpdate(prop.id, v);
                        setOpen(false);
                      }}
                      onCancel={() => setOpen(false)}
                    />
                  </Fragment>
                ))}
            </div>
          </Popover>
          <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>
            {t('db.deleteRows')}
          </Button>
        </>
      )}
      <Button size="sm" variant="ghost" onClick={onClear}>
        {t('db.clearSelection')}
      </Button>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('db.deleteRowsTitle', { count })}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
            <Button variant="danger" onClick={() => void onDelete().then(() => setConfirm(false))}>
              {t('db.deleteRows')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-secondary">{t('db.deleteRowsBody')}</p>
      </Dialog>
    </div>
  );
}
