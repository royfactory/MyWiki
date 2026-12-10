import {
  DB_LIMITS,
  FILTER_OPERATORS,
  type DatabaseDto,
  type DbPropertyDto,
  type DbViewDto,
  type FilterCondition,
  type FilterOperator,
  type ViewConfig,
  type ViewFilter,
  type ViewSort,
} from '@libro/shared';
import { Button, cn, Dialog, IconButton, Input, Menu, Popover, Select, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Kanban,
  Layers,
  ListFilter,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  SortAsc,
  Table,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  addProperty,
  createView,
  deleteView,
  orderViews,
  patchPropertyLocal,
  restoreProperty,
  updateView,
  useDeletedProperties,
} from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t, type MessageKey } from '../../i18n';
import { composing } from '../../lib/keys';
import {
  BOARD_GROUP_TYPES,
  formatDate,
  optionById,
  TABLE_GROUP_TYPES,
  TYPE_ICON,
  typeLabel,
} from './format';
import { defaultConfig, typeOptions } from './PropertyMenu';
import type { DbPropertyType } from '@libro/shared';

// 06 §5.6 공통 머리: 보기 탭(32px, 현재 탭 아래 2px text.primary) + 오른쪽 "필터 · 정렬 · 그룹 · 속성 · 검색 · 새로 만들기".
// 적용된 필터는 탭 아래 칩 줄(bg.mention). 편집 미만은 임시 적용 + "초기화" (DB-05)

const ctrl =
  'inline-flex h-7 items-center gap-1 rounded-sm px-2 text-ui-body text-secondary hover:bg-muted hover:text-primary focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus aria-expanded:bg-muted';

export const visibleProps = (db: DatabaseDto, cfg: ViewConfig): DbPropertyDto[] => {
  const title = db.properties.find((p) => p.type === 'title');
  if (!cfg.visibleProps) return db.properties;
  const byId = new Map(db.properties.map((p) => [p.id, p]));
  const list = cfg.visibleProps.map((id) => byId.get(id)).filter((p): p is DbPropertyDto => !!p);
  // 제목은 늘 보인다 (맨 앞)
  return title ? [title, ...list.filter((p) => p.id !== title.id)] : list;
};

// ── 보기 탭 ─────────────────────────────────────────────

export function ViewTabs({
  db,
  current,
  onSelect,
}: {
  db: DatabaseDto;
  current: DbViewDto;
  onSelect: (viewId: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [renaming, setRenaming] = useState<DbViewDto | null>(null);
  const [name, setName] = useState('');
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.database(db.id) });
  /** 보드 열 기본: 첫 상태·선택 속성 (DB-04) */
  const boardDefault = () =>
    (
      db.properties.find((p) => p.type === 'status') ??
      db.properties.find((p) => BOARD_GROUP_TYPES.includes(p.type))
    )?.id ?? null;
  const add = async (type: 'table' | 'board', duplicateOf?: string) => {
    try {
      const base = duplicateOf ? db.views.find((v) => v.id === duplicateOf) : null;
      const res = await createView(db.id, {
        name: base
          ? t('db.viewCopyName', { name: base.name })
          : t(type === 'table' ? 'db.viewTable' : 'db.viewBoard'),
        type: base?.type ?? type,
        ...(duplicateOf ? { duplicateOf } : {}),
        ...(!base && type === 'board' && boardDefault()
          ? { config: { boardGroupProp: boardDefault() } }
          : {}),
      });
      qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) =>
        d && !d.views.some((v) => v.id === res.view.id)
          ? { ...d, views: [...d.views, res.view] }
          : d,
      );
      onSelect(res.view.id);
    } catch (e) {
      fail(e);
    }
  };
  const remove = async (v: DbViewDto) => {
    try {
      await deleteView(db.id, v.id);
      const rest = db.views.filter((x) => x.id !== v.id);
      qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) => (d ? { ...d, views: rest } : d));
      if (v.id === current.id && rest[0]) onSelect(rest[0].id);
    } catch (e) {
      fail(e);
    }
  };
  const move = async (v: DbViewDto, d: -1 | 1) => {
    const ids = db.views.map((x) => x.id);
    const i = ids.indexOf(v.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    const byId = new Map(db.views.map((x) => [x.id, x]));
    qc.setQueryData<DatabaseDto>(qk.database(db.id), (x) =>
      x ? { ...x, views: ids.map((id) => byId.get(id)!) } : x,
    );
    try {
      await orderViews(db.id, ids);
    } catch (e) {
      refresh();
      fail(e);
    }
  };
  const setType = async (v: DbViewDto, type: 'table' | 'board') => {
    try {
      const res = await updateView(db.id, v.id, {
        type,
        ...(type === 'board' && !v.config.boardGroupProp && boardDefault()
          ? { config: { ...v.config, boardGroupProp: boardDefault() } }
          : {}),
      });
      qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) =>
        d ? { ...d, views: d.views.map((x) => (x.id === v.id ? res.view : x)) } : d,
      );
    } catch (e) {
      fail(e);
    }
  };
  const saveName = async () => {
    const v = renaming;
    const n = name.trim();
    setRenaming(null);
    if (!v || !n || n === v.name) return;
    try {
      const res = await updateView(db.id, v.id, { name: n });
      qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) =>
        d ? { ...d, views: d.views.map((x) => (x.id === v.id ? res.view : x)) } : d,
      );
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <div
        role="tablist"
        aria-label={t('db.views')}
        className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
      >
        {db.views.map((v, i) => {
          const Icon = v.type === 'board' ? Kanban : Table;
          const selected = v.id === current.id;
          return (
            <div key={v.id} className="group/tab flex shrink-0 items-center">
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSelect(v.id)}
                onKeyDown={(e) => {
                  if (composing(e)) return;
                  const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                  if (!d) return;
                  e.preventDefault();
                  const next = db.views[(i + d + db.views.length) % db.views.length];
                  if (next) {
                    onSelect(next.id);
                    requestAnimationFrame(() =>
                      (
                        document.querySelector(`[data-view-tab="${next.id}"]`) as HTMLElement | null
                      )?.focus(),
                    );
                  }
                }}
                data-view-tab={v.id}
                className={cn(
                  'relative inline-flex h-8 items-center gap-1.5 px-2 text-ui-body focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                  // 06 §5.6 현재 탭 아래 2px text.primary (글자색 그대로 = bg-current)
                  selected
                    ? 'font-semibold text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-current'
                    : 'text-secondary hover:text-primary',
                )}
              >
                <Icon size={14} aria-hidden strokeWidth={1.75} />
                <span className="max-w-40 truncate">{v.name}</span>
              </button>
              {db.canEdit && selected && (
                <Menu
                  label={t('db.viewMenu', { name: v.name })}
                  trigger={
                    <IconButton
                      size={24}
                      label={t('db.viewMenu', { name: v.name })}
                      icon={<MoreHorizontal size={14} aria-hidden />}
                    />
                  }
                  items={[
                    {
                      key: 'rename',
                      label: t('db.viewRename'),
                      onSelect: () => (setName(v.name), setRenaming(v)),
                    },
                    {
                      key: 'type',
                      label: v.type === 'table' ? t('db.viewToBoard') : t('db.viewToTable'),
                      onSelect: () => void setType(v, v.type === 'table' ? 'board' : 'table'),
                    },
                    {
                      key: 'dup',
                      label: t('db.viewDuplicate'),
                      onSelect: () => void add(v.type, v.id),
                    },
                    {
                      key: 'left',
                      label: t('db.moveLeft'),
                      disabled: i === 0,
                      onSelect: () => void move(v, -1),
                    },
                    {
                      key: 'right',
                      label: t('db.moveRight'),
                      disabled: i === db.views.length - 1,
                      onSelect: () => void move(v, 1),
                    },
                    'separator',
                    {
                      key: 'del',
                      label: t('db.viewDelete'),
                      tone: 'danger',
                      disabled: db.views.length <= 1,
                      onSelect: () => void remove(v),
                    },
                  ]}
                />
              )}
            </div>
          );
        })}
      </div>
      {db.canEdit && db.views.length < DB_LIMITS.viewsMax && (
        <Menu
          label={t('db.viewAdd')}
          trigger={
            <IconButton size={24} label={t('db.viewAdd')} icon={<Plus size={14} aria-hidden />} />
          }
          items={[
            {
              key: 'table',
              label: t('db.viewTable'),
              icon: <Table size={14} />,
              onSelect: () => void add('table'),
            },
            {
              key: 'board',
              label: t('db.viewBoard'),
              icon: <Kanban size={14} />,
              onSelect: () => void add('board'),
            },
          ]}
        />
      )}
      <Dialog
        open={!!renaming}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={t('db.viewRename')}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setRenaming(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" onClick={() => void saveName()}>
              {t('db.save')}
            </Button>
          </>
        }
      >
        <Input
          label={t('db.viewName')}
          value={name}
          maxLength={100}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (!composing(e) && e.key === 'Enter') void saveName();
          }}
        />
      </Dialog>
    </div>
  );
}

// ── 필터 ────────────────────────────────────────────────

const NO_VALUE: FilterOperator[] = [
  'is_empty',
  'is_not_empty',
  'this_week',
  'past_week',
  'next_week',
  'is_me',
  'is_not_me',
];
const isGroup = (
  c: ViewFilter['conditions'][number],
): c is { op: 'and' | 'or'; conditions: FilterCondition[] } => 'conditions' in c;

const complete = (c: FilterCondition) =>
  NO_VALUE.includes(c.operator) || (c.value !== null && c.value !== undefined && c.value !== '');
/** 값이 빠진 조건·빈 그룹을 뺀 필터 (없으면 null) */
export function completeFilter(f: ViewFilter): ViewFilter | null {
  const conditions = f.conditions
    .map((c) => (isGroup(c) ? { ...c, conditions: c.conditions.filter(complete) } : c))
    .filter((c) => (isGroup(c) ? c.conditions.length > 0 : complete(c)));
  return conditions.length ? { op: f.op, conditions } : null;
}

const opLabel = (op: FilterOperator) => t(`db.op.${op}` as MessageKey);

function newCondition(db: DatabaseDto): FilterCondition {
  const p = db.properties[0]!;
  return { propertyId: p.id, operator: FILTER_OPERATORS[p.type][0]!, value: null };
}

/** 조건 값 입력 (타입별) */
function ConditionValue({
  prop,
  cond,
  onChange,
}: {
  prop: DbPropertyDto;
  cond: FilterCondition;
  onChange: (v: FilterCondition['value']) => void;
}) {
  const [text, setText] = useState(
    cond.value === null || cond.value === undefined ? '' : String(cond.value),
  );
  useEffect(() => {
    setText(cond.value === null || cond.value === undefined ? '' : String(cond.value));
  }, [cond.value]);
  if (NO_VALUE.includes(cond.operator)) return null;
  const label = t('db.filterValue');
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select')
    return (
      <Select
        label={label}
        hideLabel
        value={typeof cond.value === 'string' ? cond.value : ''}
        options={[
          { value: '', label: t('db.filterPick') },
          ...(prop.config.options ?? []).map((o) => ({ value: o.id, label: o.name })),
        ]}
        onChange={(e) => onChange(e.target.value || null)}
        className="min-w-0 flex-1"
      />
    );
  if (prop.type === 'checkbox')
    return (
      <Select
        label={label}
        hideLabel
        value={cond.value === true ? 'true' : 'false'}
        options={[
          { value: 'true', label: t('db.checked') },
          { value: 'false', label: t('db.unchecked') },
        ]}
        onChange={(e) => onChange(e.target.value === 'true')}
        className="min-w-0 flex-1"
      />
    );
  const isDate =
    prop.type === 'date' || prop.type === 'created_time' || prop.type === 'updated_time';
  const isNum = prop.type === 'number';
  const push = () => {
    if (isNum) {
      const n = Number(text);
      onChange(text.trim() && Number.isFinite(n) ? n : null);
    } else onChange(text || null);
  };
  return (
    <input
      aria-label={label}
      type={isDate ? 'date' : 'text'}
      inputMode={isNum ? 'decimal' : undefined}
      value={text}
      maxLength={500}
      onChange={(e) => {
        setText(e.target.value);
        if (isDate) onChange(e.target.value || null);
      }}
      onBlur={push}
      onKeyDown={(e) => {
        if (!composing(e) && e.key === 'Enter') push();
      }}
      className="h-8 min-w-0 flex-1 rounded-sm border border-line-strong bg-canvas px-2 text-ui-body focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
    />
  );
}

function ConditionRow({
  db,
  cond,
  onChange,
  onRemove,
}: {
  db: DatabaseDto;
  cond: FilterCondition;
  onChange: (c: FilterCondition) => void;
  onRemove: () => void;
}) {
  const prop = db.properties.find((p) => p.id === cond.propertyId) ?? db.properties[0]!;
  const ops = FILTER_OPERATORS[prop.type];
  return (
    // H9 좁은 화면(767px 이하)은 속성·조건 / 값·삭제 두 줄
    <div className="flex flex-wrap items-center gap-1.5 md:flex-nowrap">
      <Select
        label={t('db.filterProperty')}
        hideLabel
        value={prop.id}
        options={db.properties.map((p) => ({ value: p.id, label: p.name }))}
        onChange={(e) => {
          const np = db.properties.find((p) => p.id === e.target.value)!;
          onChange({
            propertyId: np.id,
            operator: FILTER_OPERATORS[np.type][0]!,
            value: np.type === 'checkbox' ? true : null,
          });
        }}
        className="w-30 shrink-0"
      />
      <Select
        label={t('db.filterOperator')}
        hideLabel
        value={cond.operator}
        options={ops.map((o) => ({ value: o, label: opLabel(o) }))}
        onChange={(e) => {
          const op = e.target.value as FilterOperator;
          onChange({
            ...cond,
            operator: op,
            value: NO_VALUE.includes(op) ? null : (cond.value ?? null),
          });
        }}
        className="w-30 shrink-0"
      />
      <ConditionValue prop={prop} cond={cond} onChange={(value) => onChange({ ...cond, value })} />
      <IconButton
        size={24}
        label={t('db.filterRemoveNamed', { name: prop.name })}
        icon={<X size={14} aria-hidden />}
        onClick={onRemove}
      />
    </div>
  );
}

function OpSelect({
  value,
  onChange,
  label,
}: {
  value: 'and' | 'or';
  onChange: (v: 'and' | 'or') => void;
  label: string;
}) {
  return (
    <Select
      label={label}
      hideLabel
      value={value}
      options={[
        { value: 'and', label: t('db.filterAnd') },
        { value: 'or', label: t('db.filterOr') },
      ]}
      onChange={(e) => onChange(e.target.value as 'and' | 'or')}
      className="w-20 shrink-0"
    />
  );
}

export function FilterEditor({
  db,
  filter,
  onChange,
}: {
  db: DatabaseDto;
  filter: ViewFilter | null | undefined;
  onChange: (f: ViewFilter | null) => void;
}) {
  // 값을 아직 안 넣은 조건은 화면(초안)에만 두고, 완성된 조건만 보기에 저장한다 (서버는 빈 값 조건을 거절)
  const [draft, setDraft] = useState<ViewFilter>(filter ?? { op: 'and', conditions: [] });
  const saved = JSON.stringify(filter ?? null);
  const lastSent = useRef(saved);
  useEffect(() => {
    if (saved !== lastSent.current) {
      lastSent.current = saved;
      setDraft(filter ?? { op: 'and', conditions: [] });
    }
  }, [saved, filter]);
  const f = draft;
  const set = (conditions: ViewFilter['conditions'], op = f.op) => {
    const next = { op, conditions };
    setDraft(next);
    const clean = completeFilter(next);
    const out = JSON.stringify(clean);
    if (out !== lastSent.current) {
      lastSent.current = out;
      onChange(clean);
    }
  };
  const full = f.conditions.length >= DB_LIMITS.filterConditionsMax;
  return (
    <div className="flex w-130 max-w-viewport flex-col gap-2 p-3">
      {!f.conditions.length && <p className="text-ui-body text-tertiary">{t('db.filterEmpty')}</p>}
      {f.conditions.map((c, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <div className="w-18 shrink-0 pt-1 text-ui-body text-secondary">
            {i === 0 ? (
              t('db.filterWhere')
            ) : i === 1 ? (
              <OpSelect
                label={t('db.filterJoin')}
                value={f.op}
                onChange={(op) => set(f.conditions, op)}
              />
            ) : (
              t(f.op === 'and' ? 'db.filterAnd' : 'db.filterOr')
            )}
          </div>
          <div className="min-w-0 flex-1">
            {isGroup(c) ? (
              <div className="flex flex-col gap-1.5 rounded-sm border border-line bg-subtle p-2">
                {c.conditions.map((sc, j) => (
                  <div key={j} className="flex items-center gap-1.5">
                    <span className="w-14 shrink-0 text-ui-caption text-secondary">
                      {j === 0 ? (
                        t('db.filterWhere')
                      ) : j === 1 ? (
                        <OpSelect
                          label={t('db.filterJoin')}
                          value={c.op}
                          onChange={(op) =>
                            set(f.conditions.map((x, k) => (k === i ? { ...c, op } : x)))
                          }
                        />
                      ) : (
                        t(c.op === 'and' ? 'db.filterAnd' : 'db.filterOr')
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <ConditionRow
                        db={db}
                        cond={sc}
                        onChange={(n) =>
                          set(
                            f.conditions.map((x, k) =>
                              k === i
                                ? {
                                    ...c,
                                    conditions: c.conditions.map((y, m) => (m === j ? n : y)),
                                  }
                                : x,
                            ),
                          )
                        }
                        onRemove={() => {
                          const rest = c.conditions.filter((_, m) => m !== j);
                          set(
                            rest.length
                              ? f.conditions.map((x, k) =>
                                  k === i ? { ...c, conditions: rest } : x,
                                )
                              : f.conditions.filter((_, k) => k !== i),
                          );
                        }}
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    set(
                      f.conditions.map((x, k) =>
                        k === i ? { ...c, conditions: [...c.conditions, newCondition(db)] } : x,
                      ),
                    )
                  }
                  className="flex h-7 items-center gap-1 self-start rounded-sm px-1.5 text-ui-caption text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <Plus size={12} aria-hidden />
                  {t('db.filterAdd')}
                </button>
              </div>
            ) : (
              <ConditionRow
                db={db}
                cond={c}
                onChange={(n) => set(f.conditions.map((x, k) => (k === i ? n : x)))}
                onRemove={() => set(f.conditions.filter((_, k) => k !== i))}
              />
            )}
          </div>
        </div>
      ))}
      <div className="flex gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={full}
          onClick={() => set([...f.conditions, newCondition(db)])}
        >
          <Plus size={14} aria-hidden />
          {t('db.filterAdd')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={full}
          onClick={() => set([...f.conditions, { op: 'and', conditions: [newCondition(db)] }])}
        >
          <Plus size={14} aria-hidden />
          {t('db.filterAddGroup')}
        </Button>
      </div>
    </div>
  );
}

/** 필터 칩 글자 ("상태: 같음 진행 중") */
export function conditionText(db: DatabaseDto, c: FilterCondition): string {
  const p = db.properties.find((x) => x.id === c.propertyId);
  if (!p) return '';
  let v = '';
  if (c.value !== null && c.value !== undefined) {
    if (
      typeof c.value === 'string' &&
      (p.type === 'select' || p.type === 'status' || p.type === 'multi_select')
    )
      v = optionById(p, c.value)?.name ?? '';
    else if (typeof c.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.value))
      v = formatDate(c.value);
    else if (typeof c.value === 'boolean') v = c.value ? t('db.checked') : t('db.unchecked');
    else v = String(c.value);
  }
  return `${p.name}: ${opLabel(c.operator)}${v ? ` ${v}` : ''}`;
}

// ── 정렬 ────────────────────────────────────────────────

export function SortEditor({
  db,
  sorts,
  onChange,
}: {
  db: DatabaseDto;
  sorts: ViewSort[];
  onChange: (s: ViewSort[]) => void;
}) {
  const unused = db.properties.filter((p) => !sorts.some((s) => s.propertyId === p.id));
  const nameOf = (id: string) => db.properties.find((p) => p.id === id)?.name ?? '';
  return (
    <div className="flex w-95 max-w-viewport flex-col gap-2 p-3">
      {!sorts.length && <p className="text-ui-body text-tertiary">{t('db.sortEmpty')}</p>}
      {sorts.map((s, i) => (
        <div key={s.propertyId} className="flex flex-wrap items-center gap-1.5 md:flex-nowrap">
          <Select
            label={t('db.sortProperty')}
            hideLabel
            value={s.propertyId}
            options={db.properties
              .filter((p) => p.id === s.propertyId || unused.includes(p))
              .map((p) => ({ value: p.id, label: p.name }))}
            onChange={(e) =>
              onChange(sorts.map((x, k) => (k === i ? { ...x, propertyId: e.target.value } : x)))
            }
            className="min-w-0 flex-1"
          />
          <Select
            label={t('db.sortDir')}
            hideLabel
            value={s.dir}
            options={[
              { value: 'asc', label: t('db.sortAscShort') },
              { value: 'desc', label: t('db.sortDescShort') },
            ]}
            onChange={(e) =>
              onChange(sorts.map((x, k) => (k === i ? { ...x, dir: e.target.value as 'asc' } : x)))
            }
            className="w-27.5 shrink-0"
          />
          <IconButton
            size={24}
            label={t('db.moveUpNamed', { name: nameOf(s.propertyId) })}
            icon={<ArrowUp size={13} aria-hidden />}
            disabled={i === 0}
            onClick={() => {
              const n = [...sorts];
              [n[i - 1], n[i]] = [n[i]!, n[i - 1]!];
              onChange(n);
            }}
          />
          <IconButton
            size={24}
            label={t('db.sortRemoveNamed', { name: nameOf(s.propertyId) })}
            icon={<X size={14} aria-hidden />}
            onClick={() => onChange(sorts.filter((_, k) => k !== i))}
          />
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        disabled={sorts.length >= DB_LIMITS.sortsMax || !unused.length}
        onClick={() => onChange([...sorts, { propertyId: unused[0]!.id, dir: 'asc' }])}
      >
        <Plus size={14} aria-hidden />
        {t('db.sortAdd')}
      </Button>
      {sorts.length >= DB_LIMITS.sortsMax && (
        <p className="text-ui-caption text-tertiary">
          {t('db.sortMax', { n: DB_LIMITS.sortsMax })}
        </p>
      )}
    </div>
  );
}

// ── 속성 표시·추가·삭제된 속성 ─────────────────────────

export function PropertiesEditor({
  db,
  view,
  cfg,
  onConfig,
}: {
  db: DatabaseDto;
  view: DbViewDto;
  cfg: ViewConfig;
  onConfig: (patch: Partial<ViewConfig>) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const board = view.type === 'board';
  const [name, setName] = useState('');
  const [type, setType] = useState<DbPropertyType>('text');
  const [showDeleted, setShowDeleted] = useState(false);
  const deleted = useDeletedProperties(db.id, db.canEdit && showDeleted);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const nonTitle = db.properties.filter((p) => p.type !== 'title');
  // 표: visibleProps(없으면 전부), 보드: cardProps(없으면 없음)
  const shownIds = board
    ? (cfg.cardProps ?? [])
    : (cfg.visibleProps ?? nonTitle.map((p) => p.id)).filter((id) =>
        nonTitle.some((p) => p.id === id),
      );
  const ordered = [
    ...shownIds.map((id) => nonTitle.find((p) => p.id === id)!).filter(Boolean),
    ...nonTitle.filter((p) => !shownIds.includes(p.id)),
  ];
  const setShown = (ids: string[]) => onConfig(board ? { cardProps: ids } : { visibleProps: ids });
  const toggle = (id: string) =>
    setShown(shownIds.includes(id) ? shownIds.filter((x) => x !== id) : [...shownIds, id]);
  const move = (id: string, d: -1 | 1) => {
    const ids = [...shownIds];
    const i = ids.indexOf(id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setShown(ids);
  };
  const create = async () => {
    const n = name.trim();
    if (!n) return;
    try {
      const cfgDefault = defaultConfig(type);
      const res = await addProperty(db.id, {
        name: n,
        type: type as Exclude<DbPropertyType, 'title'>,
        ...(cfgDefault ? { config: cfgDefault } : {}),
        afterPropertyId: db.properties.at(-1)?.id ?? null,
      });
      patchPropertyLocal(qc, db.id, res.property);
      if (!board && cfg.visibleProps)
        onConfig({ visibleProps: [...cfg.visibleProps, res.property.id] });
      setName('');
    } catch (e) {
      fail(e);
    }
  };
  const restore = async (id: string) => {
    try {
      const res = await restoreProperty(db.id, id);
      patchPropertyLocal(qc, db.id, res.property);
      void qc.invalidateQueries({ queryKey: qk.deletedProps(db.id) });
      void qc.invalidateQueries({ queryKey: qk.dbRowsOf(db.id) });
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className="flex w-80 flex-col gap-2 p-3">
      <p className="text-ui-caption font-semibold text-tertiary">
        {board ? t('db.cardProps') : t('db.shownProps')}
      </p>
      <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
        {ordered.map((p) => {
          const Icon = TYPE_ICON[p.type];
          const on = shownIds.includes(p.id);
          return (
            <li key={p.id} className="flex h-8 items-center gap-1.5 rounded-sm px-1 hover:bg-muted">
              <Icon size={14} aria-hidden className="shrink-0 text-tertiary" />
              <span className="min-w-0 flex-1 truncate text-ui-body">{p.name}</span>
              {on && (
                <>
                  <IconButton
                    size={24}
                    label={t('db.moveUpNamed', { name: p.name })}
                    icon={<ArrowUp size={13} aria-hidden />}
                    onClick={() => move(p.id, -1)}
                  />
                  <IconButton
                    size={24}
                    label={t('db.moveDownNamed', { name: p.name })}
                    icon={<ArrowDown size={13} aria-hidden />}
                    onClick={() => move(p.id, 1)}
                  />
                </>
              )}
              <IconButton
                size={24}
                pressed={on}
                label={
                  on ? t('db.hideNamed', { name: p.name }) : t('db.showNamed', { name: p.name })
                }
                icon={on ? <Eye size={14} aria-hidden /> : <EyeOff size={14} aria-hidden />}
                onClick={() => toggle(p.id)}
              />
            </li>
          );
        })}
      </ul>
      {db.canEdit && db.properties.length < DB_LIMITS.propertiesMax && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-2">
          <p className="text-ui-caption font-semibold text-tertiary">{t('db.propertyAdd')}</p>
          <div className="flex gap-1.5">
            <Input
              label={t('db.propertyName')}
              hideLabel
              placeholder={t('db.propertyName')}
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (!composing(e) && e.key === 'Enter') void create();
              }}
              className="min-w-0 flex-1"
            />
            <Select
              label={t('db.propertyType')}
              hideLabel
              value={type}
              options={typeOptions()}
              onChange={(e) => setType(e.target.value as DbPropertyType)}
              className="w-27.5"
            />
          </div>
          <Button size="sm" variant="primary" disabled={!name.trim()} onClick={() => void create()}>
            {t('db.propertyAdd')}
          </Button>
        </div>
      )}
      {db.canEdit && (
        <div className="border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={showDeleted}
            onClick={() => setShowDeleted((s) => !s)}
            className="flex h-7 w-full items-center gap-1.5 rounded-sm px-1 text-ui-body text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Trash2 size={14} aria-hidden />
            {t('db.deletedProps')}
          </button>
          {showDeleted && (
            <ul className="mt-1 flex flex-col gap-0.5">
              {deleted.data?.length === 0 && (
                <li className="px-1 text-ui-caption text-tertiary">{t('db.deletedPropsEmpty')}</li>
              )}
              {deleted.data?.map((p) => (
                <li key={p.id} className="flex h-8 items-center gap-1.5 px-1">
                  <span className="min-w-0 flex-1 truncate text-ui-body">
                    {p.name}
                    <span className="ml-1 text-ui-caption text-tertiary">
                      {t('db.restorableUntil', { date: formatDate(p.restorableUntil) })}
                    </span>
                  </span>
                  <Button size="sm" onClick={() => void restore(p.id)}>
                    <RotateCcw size={13} aria-hidden />
                    {t('db.restore')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// ── 도구 줄 ─────────────────────────────────────────────

export function ViewToolbarControls({
  db,
  view,
  cfg,
  temporary,
  onConfig,
  onReset,
  search,
  onSearch,
}: {
  db: DatabaseDto;
  view: DbViewDto;
  cfg: ViewConfig;
  /** 편집 미만이 임시로 바꾼 설정이 있다 */
  temporary: boolean;
  onConfig: (patch: Partial<ViewConfig>) => void;
  onReset: () => void;
  search: string;
  onSearch: (q: string) => void;
}) {
  const [searchOpen, setSearchOpen] = useState(!!search);
  const searchBtn = useRef<HTMLButtonElement>(null);
  // M11 검색을 닫으면 검색 버튼으로 돌아간다
  const closeSearch = () => {
    onSearch('');
    setSearchOpen(false);
    requestAnimationFrame(() => searchBtn.current?.focus());
  };
  const nFilter = cfg.filter?.conditions.length ?? 0;
  const nSort = cfg.sorts?.length ?? 0;
  const groupTypes = view.type === 'board' ? BOARD_GROUP_TYPES : TABLE_GROUP_TYPES;
  const groupKeyName = view.type === 'board' ? 'boardGroupProp' : 'groupBy';
  const groupVal = (view.type === 'board' ? cfg.boardGroupProp : cfg.groupBy) ?? '';
  return (
    <div className="flex flex-wrap items-center gap-0.5">
      {temporary && (
        <button type="button" onClick={onReset} className={cn(ctrl, 'text-link')}>
          <RotateCcw size={14} aria-hidden />
          {t('db.resetTemporary')}
        </button>
      )}
      <Popover
        label={t('db.filter')}
        align="end"
        trigger={
          <button type="button" className={cn(ctrl, nFilter && 'text-link')}>
            <ListFilter size={14} aria-hidden />
            {nFilter ? t('db.filterCount', { count: nFilter }) : t('db.filter')}
          </button>
        }
      >
        <FilterEditor db={db} filter={cfg.filter} onChange={(filter) => onConfig({ filter })} />
      </Popover>
      <Popover
        label={t('db.sort')}
        align="end"
        trigger={
          <button type="button" className={cn(ctrl, nSort && 'text-link')}>
            <SortAsc size={14} aria-hidden />
            {nSort ? t('db.sortCount', { count: nSort }) : t('db.sort')}
          </button>
        }
      >
        <SortEditor db={db} sorts={cfg.sorts ?? []} onChange={(sorts) => onConfig({ sorts })} />
      </Popover>
      <Popover
        label={t('db.group')}
        align="end"
        trigger={
          <button type="button" className={cn(ctrl, groupVal && 'text-link')}>
            <Layers size={14} aria-hidden />
            {groupVal
              ? t('db.groupNamed', {
                  name: db.properties.find((p) => p.id === groupVal)?.name ?? '',
                })
              : t('db.group')}
          </button>
        }
      >
        <div className="w-65 max-w-viewport p-3">
          <Select
            label={view.type === 'board' ? t('db.boardGroupBy') : t('db.groupBy')}
            value={groupVal}
            options={[
              ...(view.type === 'board' ? [] : [{ value: '', label: t('db.groupNone') }]),
              ...(view.type === 'board' && !groupVal
                ? [{ value: '', label: t('db.filterPick') }]
                : []),
              ...db.properties
                .filter((p) => groupTypes.includes(p.type))
                .map((p) => ({ value: p.id, label: `${p.name} · ${typeLabel(p.type)}` })),
            ]}
            onChange={(e) => onConfig({ [groupKeyName]: e.target.value || null })}
          />
        </div>
      </Popover>
      <Popover
        label={t('db.properties')}
        align="end"
        trigger={
          <button type="button" className={ctrl}>
            <SlidersHorizontal size={14} aria-hidden />
            {t('db.properties')}
          </button>
        }
      >
        <PropertiesEditor db={db} view={view} cfg={cfg} onConfig={onConfig} />
      </Popover>
      {searchOpen ? (
        <div className="flex items-center">
          <input
            autoFocus
            aria-label={t('db.search')}
            placeholder={t('db.searchPlaceholder')}
            value={search}
            maxLength={200}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => {
              if (!composing(e) && e.key === 'Escape') {
                e.preventDefault();
                closeSearch();
              }
            }}
            className="h-7 w-40 rounded-sm border border-line-strong bg-canvas px-2 text-ui-body focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
          />
          <IconButton
            size={24}
            label={t('db.searchClose')}
            icon={<X size={14} aria-hidden />}
            onClick={closeSearch}
          />
        </div>
      ) : (
        <IconButton
          ref={searchBtn}
          size={28}
          label={t('db.search')}
          icon={<Search size={15} aria-hidden />}
          onClick={() => setSearchOpen(true)}
        />
      )}
    </div>
  );
}

/** 탭 아래 필터 칩 (bg.mention). 누르면 필터 편집 */
export function FilterChips({
  db,
  cfg,
  onConfig,
}: {
  db: DatabaseDto;
  cfg: ViewConfig;
  onConfig: (patch: Partial<ViewConfig>) => void;
}) {
  const conds = cfg.filter?.conditions ?? [];
  if (!conds.length) return null;
  return (
    <ul aria-label={t('db.activeFilters')} className="flex flex-wrap items-center gap-1 py-1">
      {conds.map((c, i) => (
        <li key={i}>
          <Popover
            label={t('db.filter')}
            trigger={
              <button
                type="button"
                className="inline-flex h-6 max-w-70 items-center rounded-xs bg-mention px-2 text-ui-caption text-primary focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="truncate">
                  {isGroup(c)
                    ? t('db.filterGroupChip', { count: c.conditions.length })
                    : conditionText(db, c)}
                </span>
              </button>
            }
          >
            <FilterEditor db={db} filter={cfg.filter} onChange={(filter) => onConfig({ filter })} />
          </Popover>
        </li>
      ))}
    </ul>
  );
}
