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
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { ChevronRight, Maximize2, MoreHorizontal, Plus } from 'lucide-react';
import {
  Fragment,
  memo,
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
import { useCellFocus, type CellFocus } from './store';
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

/** 그룹(보드 열) 이름 글자 — 버튼 이름에 대상을 넣는다 */
export function groupName(
  prop: DbPropertyDto | undefined,
  key: string | null,
  users: Record<string, UserRef>,
): string {
  if (key === null || !prop) return t('db.noValue');
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select')
    return optionById(prop, key)?.name ?? key;
  if (prop.type === 'checkbox') return key === 'true' ? t('db.checked') : t('db.unchecked');
  return users[key]?.name ?? t('db.unknownUser');
}

export function groupLabel(
  prop: DbPropertyDto | undefined,
  key: string | null,
  users: Record<string, UserRef>,
) {
  if (key === null || !prop)
    return <span className="text-ui-body text-tertiary">{t('db.noValue')}</span>;
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
    const o = optionById(prop, key);
    return o ? (
      <Tag name={o.name} color={o.color} dot={prop.type === 'status'} />
    ) : (
      <span className="text-ui-body">{key}</span>
    );
  }
  if (prop.type === 'checkbox')
    return (
      <span className="text-ui-body">{key === 'true' ? t('db.checked') : t('db.unchecked')}</span>
    );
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
  const propWidths = cfg.propWidths;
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

  // ── 포커스·편집 ──
  const [active, setActive] = useState<{ rowId: string; col: number } | null>(null);
  // H3 활성 행은 화면 밖으로 스크롤돼도 그려 둔다 (포커스가 body로 빠지지 않게)
  const activeIdx = useMemo(
    () => (active ? items.findIndex((it) => it.kind === 'row' && it.row.id === active.rowId) : -1),
    [items, active],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const r = defaultRangeExtractor(range);
      if (activeIdx >= 0 && !r.includes(activeIdx)) return [...r, activeIdx].sort((a, b) => a - b);
      return r;
    },
    [activeIdx],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({
    rangeExtractor,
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
  /** M7 Shift+F10·메뉴 키로 연 행 메뉴 */
  const [menuRow, setMenuRow] = useState<string | null>(null);
  /** H7 머리 줄은 탭 정지 하나 (방향키로 열 사이 이동) */
  const [headCol, setHeadCol] = useState(0);
  const [calcCol, setCalcCol] = useState(0);
  const onHeadKey = (e: KeyboardEvent<HTMLElement>, c: number) => {
    if (composing(e)) return;
    const p = cols[c];
    // Ctrl·Alt + ←→: 열 폭 ±16px
    if (p && (e.ctrlKey || e.altKey) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      resizeKey(p, e);
      return;
    }
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const max = cols.length - (db.canEdit ? 0 : 1);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? max : d ? c + d : -1;
    if (n < 0 || n > max) return;
    e.preventDefault();
    setHeadCol(n);
    scrollRef.current?.querySelector<HTMLElement>(`[data-head="${n}"]`)?.focus();
  };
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

  const [editing, setEditing] = useState<{
    rowId: string;
    pid: string;
    initialText?: string;
  } | null>(null);
  const focusAfter = useRef(false);
  useCellPresence(db.id, editing ? { rowId: editing.rowId, propertyId: editing.pid } : null);
  const others = useCellFocus((s) => s.byDb[db.id]);
  const otherAt = useMemo(() => {
    const m = new Map<string, CellFocus>();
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
        if ((e.ctrlKey || e.metaKey) && p?.type === 'url' && typeof row.values[p.id] === 'string')
          window.open(String(row.values[p.id]), '_blank', 'noopener,noreferrer');
        else if (e.shiftKey || e.altKey) onOpenRow(row.id);
        else startEdit(row, c);
        return;
      case 'ContextMenu':
        e.preventDefault();
        setMenuRow(row.id);
        return;
      case 'F10':
        if (e.shiftKey) {
          e.preventDefault();
          setMenuRow(row.id);
        }
        return;
      case 'a':
      case 'A':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          setSelected(new Set(rowIds));
          return;
        }
        break;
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
    }
    switch (e.key) {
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

  const colW = useMemo(
    () => cols.map((p) => widths[p.id] ?? colWidth(p, { propWidths: propWidths ?? {} })),
    [cols, widths, propWidths],
  );
  const rowIndexOf = useMemo(() => new Map(rowIds.map((id, i) => [id, i])), [rowIds]);
  const otherByRow = useMemo(() => {
    const m = new Map<string, Map<string, { name: string; userId: string }>>();
    for (const f of otherAt.values()) {
      const r = m.get(f.rowId) ?? new Map();
      r.set(f.propertyId, f);
      m.set(f.rowId, r);
    }
    return m;
  }, [otherAt]);
  // 줄 컴포넌트가 쓰는 동작: 객체는 한 번만 만들고 최신 함수는 ref로 (memo가 깨지지 않게)
  const latest = useRef<RowApi | null>(null);
  latest.current = {
    toggleRow,
    setActive: (rowId, col) => setActive({ rowId, col }),
    startEdit: (row, col) => startEdit(row, col),
    commit,
    cancelEdit: (rowId, col) => {
      setEditing(null);
      focusAfter.current = true;
      setActive({ rowId, col });
    },
    openRow: onOpenRow,
    insert: (row, where) =>
      void actions
        .addRow({
          viewId: view.id,
          ...(where === 'above' ? { beforeRowId: row.id } : { afterRowId: row.id }),
        })
        .then((r) => {
          if (r)
            setTimeout(() => moveTo(rowIds.indexOf(row.id) + (where === 'above' ? 0 : 1), 0), 50);
        }),
    deleteRow: (id) => void actions.deleteRows([id]),
    setMenuRow: (id) => {
      const prev = menuRow;
      setMenuRow(id);
      // 메뉴를 닫으면 그 행의 셀로 돌아간다 (Radix가 트리거로 돌린 뒤에)
      if (!id && prev)
        setTimeout(() => {
          const col = active?.rowId === prev ? active.col : 0;
          cellEl(prev, col)?.focus({ preventScroll: true });
        }, 0);
    },
    createOption,
  };
  const api = useMemo<RowApi>(
    () => ({
      toggleRow: (id) => latest.current!.toggleRow(id),
      setActive: (r, c) => latest.current!.setActive(r, c),
      startEdit: (r, c) => latest.current!.startEdit(r, c),
      commit: (r, p, v, m) => latest.current!.commit(r, p, v, m),
      cancelEdit: (r, c) => latest.current!.cancelEdit(r, c),
      openRow: (id) => latest.current!.openRow(id),
      insert: (r, w) => latest.current!.insert(r, w),
      deleteRow: (id) => latest.current!.deleteRow(id),
      setMenuRow: (id) => latest.current!.setMenuRow(id),
      createOption: (p, o) => latest.current!.createOption(p, o),
    }),
    [],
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

  const stickyCell = 'sticky z-2 bg-canvas';
  return (
    <div className="relative flex flex-col">
      {/* 선택 수 안내는 늘 있는 live 영역 (나타날 때 처음부터 읽히게) */}
      <p aria-live="polite" className="sr-only">
        {selected.size ? t('db.selectedCount', { count: selected.size }) : ''}
      </p>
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
          inline ? 'max-h-120' : 'max-h-[calc(100dvh-240px)] min-h-50',
        )}
      >
        <div
          role="grid"
          aria-label={t('db.tableLabel', { name: view.name })}
          aria-rowcount={groupProp ? -1 : total + 1}
          aria-colcount={cols.length}
          aria-multiselectable
          onKeyDown={onGridKey}
          style={{ width: innerW }}
          className="relative text-doc-table"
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
                  tabIndex={-1}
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
                      c === 0 && freeze && cn(stickyCell, 'z-3'),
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
                          data-head={c}
                          tabIndex={headCol === c ? 0 : -1}
                          aria-keyshortcuts="Control+ArrowLeft Control+ArrowRight"
                          onFocus={() => setHeadCol(c)}
                          onKeyDown={(e) => onHeadKey(e, c)}
                          onDragStart={(e) => {
                            if (p.type === 'title') return e.preventDefault();
                            dragCol.current = p.id;
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-ui-title-sm text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
                        >
                          <Icon size={14} aria-hidden strokeWidth={1.75} className="shrink-0" />
                          <span className="truncate">{p.name}</span>
                          {p.converting && (
                            <span className="ml-auto text-ui-caption font-normal text-tertiary">
                              {t('db.convertingShort')}
                            </span>
                          )}
                        </button>
                      }
                    />
                    {/* 리사이즈 핸들 4px (키보드는 머리 버튼에서 Ctrl·Alt + ←→) */}
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={t('db.resizeColumn', { name: p.name })}
                      aria-valuenow={width(p)}
                      aria-valuemin={MIN_COL}
                      aria-valuemax={2000}
                      onPointerDown={(e) => resizeStart(p, e)}
                      className="absolute top-0 -right-0.5 z-4 h-full w-1 cursor-col-resize hover:bg-focus"
                    />
                  </div>
                );
              })}
              <div className="flex items-center justify-center" style={{ width: ADD_W }}>
                {db.canEdit && (
                  <AddPropertyButton
                    db={db}
                    headIndex={cols.length}
                    tabIndex={headCol === cols.length ? 0 : -1}
                    onKeyDown={(e) => onHeadKey(e, cols.length)}
                    onFocus={() => setHeadCol(cols.length)}
                  />
                )}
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
                    aria-rowindex={vi.index + 2}
                    className="absolute left-0 flex items-center px-3 text-ui-caption text-tertiary"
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
                    aria-rowindex={vi.index + 2}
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
                        aria-label={t(
                          it.collapsed ? 'db.groupExpandNamed' : 'db.groupCollapseNamed',
                          {
                            name: groupName(groupProp, it.key, users),
                          },
                        )}
                        onClick={() => toggleGroup(it.key)}
                        className="inline-flex size-6 items-center justify-center rounded-sm text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
                      >
                        <ChevronRight
                          size={14}
                          aria-hidden
                          className={cn('transition-transform', !it.collapsed && 'rotate-90')}
                        />
                      </button>
                      {groupLabel(groupProp, it.key, users)}
                      {it.count !== null && (
                        <span className="text-ui-caption text-tertiary">{it.count}</span>
                      )}
                    </div>
                  </div>
                );
              const row = it.row;
              const rowIndex = rowIndexOf.get(row.id) ?? 0;
              return (
                <TableRow
                  key={row.id}
                  row={row}
                  rowIndex={rowIndex}
                  ariaRowIndex={groupProp ? vi.index + 2 : rowIndex + 2}
                  menuOpen={menuRow === row.id}
                  top={top}
                  innerW={innerW}
                  cols={cols}
                  colW={colW}
                  freeze={freeze}
                  isSel={selected.has(row.id)}
                  activeCol={active?.rowId === row.id ? active.col : null}
                  firstTab={!active && rowIndex === 0}
                  editing={editing?.rowId === row.id ? editing : null}
                  others={otherByRow.get(row.id)}
                  users={users}
                  db={db}
                  api={api}
                />
              );
            })}
          </div>
        </div>
        {/* + 새 행 36px (표 밖 — grid 안에는 행만) */}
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
        {/* 계산 행: 탭 정지 하나, ←→로 열 사이 */}
        <div
          role="group"
          aria-label={t('db.calcRow')}
          className="group/calc sticky bottom-0 z-10 flex border-t border-line bg-canvas text-ui-caption text-tertiary"
          style={{ height: ROW_H, width: innerW }}
        >
          <div style={{ width: SEL_W }} className={cn(freeze && 'sticky left-0 bg-canvas')} />
          {cols.map((p, c) => (
            <div
              key={p.id}
              className={cn(
                'flex shrink-0 items-center justify-end px-2',
                c === 0 && freeze && 'sticky z-1 bg-canvas',
              )}
              style={{ width: width(p), ...(c === 0 && freeze ? { left: SEL_W } : {}) }}
            >
              <CalcCell
                index={c}
                tabIndex={c === calcCol ? 0 : -1}
                onFocusIndex={setCalcCol}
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
        {!rows.length && !hasMore && (
          <p className="px-3 py-4 text-ui-body text-tertiary">{t('db.noRows')}</p>
        )}
      </div>
    </div>
  );
}

interface RowApi {
  toggleRow: (id: string) => void;
  setActive: (rowId: string, col: number) => void;
  startEdit: (row: RowDto, col: number) => void;
  commit: (row: RowDto, p: DbPropertyDto, value: CellValue, move: Move) => void;
  cancelEdit: (rowId: string, col: number) => void;
  openRow: (rowId: string) => void;
  insert: (row: RowDto, where: 'above' | 'below') => void;
  deleteRow: (rowId: string) => void;
  setMenuRow: (rowId: string | null) => void;
  createOption: (
    p: DbPropertyDto,
    opt: { id: string; name: string; color: TagColor },
  ) => Promise<void>;
}

/** 표 한 줄. 스크롤할 때 이미 그린 줄은 다시 그리지 않는다 (DB-03 5,000행 끊김 없음) */
const TableRow = memo(function TableRow({
  row,
  rowIndex,
  ariaRowIndex,
  menuOpen,
  top,
  innerW,
  cols,
  colW,
  freeze,
  isSel,
  activeCol,
  firstTab,
  editing,
  others,
  users,
  db,
  api,
}: {
  row: RowDto;
  rowIndex: number;
  ariaRowIndex: number;
  menuOpen: boolean;
  top: number;
  innerW: number;
  cols: DbPropertyDto[];
  colW: number[];
  freeze: boolean;
  isSel: boolean;
  activeCol: number | null;
  firstTab: boolean;
  editing: { pid: string; initialText?: string } | null;
  others: Map<string, { name: string; userId: string }> | undefined;
  users: Record<string, UserRef>;
  db: DatabaseDto;
  api: RowApi;
}) {
  const title = row.title || t('page.untitled');
  return (
    <div
      role="row"
      aria-rowindex={ariaRowIndex}
      aria-selected={isSel}
      data-row-title={row.title}
      className={cn(
        'group/row absolute left-0 flex border-b border-line',
        isSel ? 'bg-selection' : 'hover:bg-muted',
      )}
      style={{ top, height: ROW_H, width: innerW }}
    >
      <div
        className={cn(
          'flex items-center justify-center',
          freeze && 'sticky left-0 z-2',
          freeze && (isSel ? 'bg-selection' : 'bg-canvas group-hover/row:bg-muted'),
        )}
        style={{ width: SEL_W }}
      >
        <span
          className={cn(
            isSel ? '' : 'opacity-0 group-hover/row:opacity-100 focus-within:opacity-100',
          )}
        >
          <Checkbox
            tabIndex={-1}
            checked={isSel}
            onCheckedChange={() => api.toggleRow(row.id)}
            ariaLabel={t('db.selectRow', { title })}
          />
        </span>
      </div>
      {cols.map((p, c) => {
        const v = cellValue(row, p);
        const isActive = activeCol === c;
        const isEditing = editing?.pid === p.id;
        const other = others?.get(p.id);
        const ci = other ? collabColorIndex(other.userId) - 1 : 0;
        return (
          <div
            key={p.id}
            // H4 이름은 내용(값)에서, 열은 머리글(aria-colindex), 행은 제목 셀(rowheader)로 읽는다
            role={p.type === 'title' ? 'rowheader' : 'gridcell'}
            aria-colindex={c + 1}
            aria-readonly={!canEditProp(p, db.canEdit) || undefined}
            data-cell={`${row.id}:${c}`}
            data-prop={p.name}
            tabIndex={isActive || (firstTab && c === 0) ? 0 : -1}
            onClick={() => api.setActive(row.id, c)}
            onDoubleClick={() => api.startEdit(row, c)}
            onFocus={() => !isActive && api.setActive(row.id, c)}
            className={cn(
              'relative flex shrink-0 items-center border-r border-line px-2 outline-none',
              p.type === 'number' && 'justify-end',
              isActive &&
                !isEditing &&
                cn(
                  'outline-2 -outline-offset-2 outline-solid',
                  isSel ? 'outline-focus-selected' : 'outline-focus',
                ),
              other &&
                !isEditing &&
                cn('outline-2 -outline-offset-2 outline-solid', COLLAB_OUTLINE[ci]),
              c === 0 &&
                freeze &&
                cn('sticky z-1', isSel ? 'bg-selection' : 'bg-canvas group-hover/row:bg-muted'),
            )}
            style={{ width: colW[c], ...(c === 0 && freeze ? { left: SEL_W } : {}) }}
          >
            <span
              className={cn(
                'min-w-0 flex-1 overflow-hidden',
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
                  aria-pressed={v === true}
                  onClick={(e) => {
                    e.stopPropagation();
                    api.startEdit(row, c);
                  }}
                  className="flex items-center"
                >
                  <CellView prop={p} value={v} users={users} />
                </button>
              ) : (
                <CellView prop={p} value={v} users={users} inGrid />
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
                    api.openRow(row.id);
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-sm border border-line bg-canvas px-1.5 text-ui-caption text-secondary hover:bg-muted"
                >
                  <Maximize2 size={12} aria-hidden />
                  {t('db.open')}
                </button>
                <RowMenu
                  row={row}
                  db={db}
                  open={menuOpen}
                  onOpenChange={(o) => api.setMenuRow(o ? row.id : null)}
                  onOpen={() => api.openRow(row.id)}
                  onInsert={(where) => api.insert(row, where)}
                  onDelete={() => api.deleteRow(row.id)}
                />
              </span>
            )}
            {other && !isEditing && (
              <span
                aria-hidden
                className={cn(
                  // M1 첫 행은 고정 머리 밑에 가리지 않게 셀 아래쪽에
                  'absolute right-1 z-5 rounded-xs px-1.5 py-px text-ui-caption font-semibold text-collab-label',
                  rowIndex === 0 ? '-bottom-2 rounded-tr-none' : '-top-2 rounded-br-none',
                  COLLAB_BG[ci],
                )}
              >
                {other.name}
              </span>
            )}
            {other && (
              <span className="sr-only">{t('db.cellEditingBy', { name: other.name })}</span>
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
                  onCommit={(val, move) => api.commit(row, p, val, move)}
                  onCancel={() => api.cancelEdit(row.id, c)}
                  {...(db.canEdit ? { onCreateOption: (o) => api.createOption(p, o) } : {})}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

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

function AddPropertyButton({
  db,
  headIndex,
  tabIndex,
  onKeyDown,
  onFocus,
}: {
  db: DatabaseDto;
  headIndex: number;
  tabIndex: number;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onFocus: () => void;
}) {
  return (
    <Popover
      label={t('db.propertyAdd')}
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t('db.propertyAdd')}
          data-head={headIndex}
          tabIndex={tabIndex}
          onKeyDown={onKeyDown}
          onFocus={onFocus}
          className="inline-flex size-7 items-center justify-center rounded-sm text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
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
  open,
  onOpenChange,
  onOpen,
  onInsert,
  onDelete,
}: {
  row: RowDto;
  db: DatabaseDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
      open={open}
      onOpenChange={onOpenChange}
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
  index,
  tabIndex,
  onFocusIndex,
  prop,
  kind,
  value,
  total,
  onChange,
}: {
  index: number;
  tabIndex: number;
  onFocusIndex: (i: number) => void;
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
          data-calc={index}
          tabIndex={tabIndex}
          aria-label={
            kind
              ? `${t('db.calcMenu', { name: prop.name })}: ${t(`db.calc.${kind}` as MessageKey)} ${fmt(shown)}`
              : t('db.calcMenu', { name: prop.name })
          }
          onFocus={() => onFocusIndex(index)}
          onKeyDown={(e) => {
            if (composing(e)) return;
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!d) return;
            const next = e.currentTarget
              .closest('[role="group"]')
              ?.querySelector<HTMLElement>(`[data-calc="${index + d}"]`);
            if (next) {
              e.preventDefault();
              next.focus();
            }
          }}
          className="inline-flex h-6 max-w-full items-center gap-1 truncate rounded-sm px-1.5 hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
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
        {
          radio: t('db.calcMenu', { name: prop.name }),
          value: kind ?? 'none',
          onValueChange: (v) => onChange(v === 'none' ? null : (v as CalcKind)),
          options: [
            { value: 'none', label: t('db.calc.none') },
            ...kinds.map((k) => ({ value: k, label: t(`db.calc.${k}` as MessageKey) })),
          ],
        },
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
      // 표를 밀어내지 않게 표 위에 떠 있다 (레이아웃 이동 없음)
      className="fixed bottom-6 left-1/2 z-20 flex h-10 -translate-x-1/2 items-center gap-2 rounded-lg border border-line bg-canvas px-3 text-ui-body shadow-menu"
    >
      <span className="font-semibold text-link">{t('db.selectedCount', { count })}</span>
      {db.canEdit && (
        <>
          <Popover
            label={t('db.bulkEdit')}
            open={open}
            onOpenChange={setOpen}
            trigger={<Button size="sm">{t('db.bulkEdit')}</Button>}
          >
            <div className="flex w-75 flex-col gap-2 p-3">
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
        <p className="text-ui-body text-secondary">{t('db.deleteRowsBody')}</p>
      </Dialog>
    </div>
  );
}
