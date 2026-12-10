import {
  DB_PROPERTY_TYPES,
  DEFAULT_STATUS_OPTIONS,
  type DatabaseDto,
  type DbPropertyDto,
  type DbPropertyType,
  type PropertyConfig,
  type SelectOption,
  type StatusOption,
} from '@libro/shared';
import { Button, Dialog, IconButton, Input, Select, Switch, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  EyeOff,
  Plus,
  SortAsc,
  SortDesc,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import {
  convertPreview,
  convertProperty,
  deleteProperty,
  patchPropertyLocal,
  updateProperty,
} from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { composing } from '../../lib/keys';
import { trackJob } from '../../lib/jobs';
import {
  colorLabel,
  isReadonlyType,
  newOptionId,
  nextColor,
  options as optionsOf,
  TAG_CLASS,
  TAG_COLOR_LIST,
  typeLabel,
  type TagColor,
} from './format';

// DB-02 속성 메뉴: 이름·타입(변환 미리보기 → 확인)·형식·선택 옵션·순서·숨김·정렬·삭제

/** 새로 만들 수 있는 타입 (제목은 DB마다 하나) */
export const CREATABLE_TYPES = DB_PROPERTY_TYPES.filter((x) => x !== 'title');

export function typeOptions() {
  return CREATABLE_TYPES.map((x) => ({ value: x, label: typeLabel(x) }));
}

/** 새 속성의 기본 설정 */
export function defaultConfig(type: DbPropertyType): PropertyConfig | undefined {
  if (type === 'status')
    return {
      options: DEFAULT_STATUS_OPTIONS.map((o, i) => ({
        ...o,
        id: `s${i}${newOptionId().slice(1, 6)}`,
      })),
    };
  if (type === 'select' || type === 'multi_select') return { options: [] };
  if (type === 'number') return { format: 'decimal' };
  return undefined;
}

export interface PropertyMenuProps {
  db: DatabaseDto;
  prop: DbPropertyDto;
  /** 표 보기에서만 (열 순서·숨김·정렬) */
  onSort?: (dir: 'asc' | 'desc') => void;
  onHide?: () => void;
  onMove?: (dir: -1 | 1) => void;
  onClose: () => void;
}

/** 속성 머리 메뉴 본문 (Popover 안) */
export function PropertyMenuBody({ db, prop, onSort, onHide, onMove, onClose }: PropertyMenuProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(prop.name);
  const [convertTo, setConvertTo] = useState<{
    type: DbPropertyType;
    cleared: number;
    total: number;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editable = db.canEdit && !prop.converting;
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });

  const save = async (body: Parameters<typeof updateProperty>[2]) => {
    try {
      const res = await updateProperty(db.id, prop.id, body);
      patchPropertyLocal(qc, db.id, res.property);
    } catch (e) {
      fail(e);
    }
  };
  const rename = () => {
    const n = name.trim();
    if (n && n !== prop.name) void save({ name: n });
    else setName(prop.name);
  };
  const askConvert = async (type: DbPropertyType) => {
    if (type === prop.type) return;
    try {
      const p = await convertPreview(db.id, prop.id, type);
      setConvertTo({ type, cleared: p.cleared, total: p.total });
    } catch (e) {
      fail(e);
    }
  };
  const runConvert = async () => {
    if (!convertTo) return;
    const type = convertTo.type as Exclude<DbPropertyType, 'title'>;
    setConvertTo(null);
    try {
      const keep =
        prop.config.options?.length && ['select', 'multi_select', 'status'].includes(type);
      const cfg = keep ? { options: prop.config.options } : defaultConfig(type);
      const { jobId } = await convertProperty(db.id, prop.id, {
        type,
        ...(cfg ? { config: cfg } : {}),
      });
      trackJob(jobId, 'db.convert_property');
      // 서버가 converting=true를 이벤트로 보내기 전에도 읽기 전용으로 보인다
      patchPropertyLocal(qc, db.id, { ...prop, converting: true });
      toast.show({ message: t('db.converting', { name: prop.name }) });
      onClose();
    } catch (e) {
      fail(e);
    }
  };
  const remove = async () => {
    setConfirmDelete(false);
    try {
      await deleteProperty(db.id, prop.id);
      qc.setQueryData<DatabaseDto>(qk.database(db.id), (d) =>
        d ? { ...d, properties: d.properties.filter((p) => p.id !== prop.id) } : d,
      );
      void qc.invalidateQueries({ queryKey: qk.deletedProps(db.id) });
      toast.show({ message: t('db.propertyDeleted', { name: prop.name }) });
      onClose();
    } catch (e) {
      fail(e);
    }
  };

  const item =
    'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui-body text-primary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50';
  return (
    <div className="flex w-65 flex-col gap-1 p-2">
      <Input
        label={t('db.propertyName')}
        hideLabel
        value={name}
        disabled={!editable}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        onBlur={rename}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            rename();
          }
        }}
      />
      {prop.type !== 'title' && (
        <Select
          label={t('db.propertyType')}
          value={prop.type}
          disabled={!editable}
          options={typeOptions()}
          onChange={(e) => void askConvert(e.target.value as DbPropertyType)}
        />
      )}
      {prop.converting && (
        <p role="status" className="text-ui-caption text-secondary">
          {t('db.convertingReadonly')}
        </p>
      )}
      {prop.type === 'number' && (
        <Select
          label={t('db.numberFormat')}
          value={prop.config.format ?? 'decimal'}
          disabled={!editable}
          options={(['integer', 'decimal', 'percent', 'krw'] as const).map((f) => ({
            value: f,
            label: t(`db.format.${f}`),
          }))}
          onChange={(e) =>
            void save({ config: { ...prop.config, format: e.target.value as 'integer' } })
          }
        />
      )}
      {prop.type === 'date' && (
        <div className="flex flex-col gap-2 py-1">
          <Switch
            label={t('db.dateIncludeTime')}
            checked={!!prop.config.includeTime}
            disabled={!editable}
            onCheckedChange={(v) => void save({ config: { ...prop.config, includeTime: v } })}
          />
          <Switch
            label={t('db.dateWithEnd')}
            checked={!!prop.config.withEnd}
            disabled={!editable}
            onCheckedChange={(v) => void save({ config: { ...prop.config, withEnd: v } })}
          />
        </div>
      )}
      {(prop.type === 'select' || prop.type === 'multi_select' || prop.type === 'status') && (
        <OptionsEditor
          prop={prop}
          disabled={!editable}
          onChange={(opts) => save({ config: { ...prop.config, options: opts } })}
        />
      )}
      <div className="my-1 h-px bg-line" />
      {onSort && (
        <>
          <button type="button" className={item} onClick={() => (onSort('asc'), onClose())}>
            <SortAsc size={15} aria-hidden className="text-secondary" />
            {t('db.sortAsc')}
          </button>
          <button type="button" className={item} onClick={() => (onSort('desc'), onClose())}>
            <SortDesc size={15} aria-hidden className="text-secondary" />
            {t('db.sortDesc')}
          </button>
        </>
      )}
      {onMove && (
        <>
          <button type="button" className={item} onClick={() => onMove(-1)}>
            <ArrowLeft size={15} aria-hidden className="text-secondary" />
            {t('db.moveLeft')}
          </button>
          <button type="button" className={item} onClick={() => onMove(1)}>
            <ArrowRight size={15} aria-hidden className="text-secondary" />
            {t('db.moveRight')}
          </button>
        </>
      )}
      {onHide && prop.type !== 'title' && (
        <button type="button" className={item} onClick={() => (onHide(), onClose())}>
          <EyeOff size={15} aria-hidden className="text-secondary" />
          {t('db.hideProperty')}
        </button>
      )}
      {db.canEdit && prop.type !== 'title' && (
        <button
          type="button"
          className={`${item} text-danger`}
          onClick={() => setConfirmDelete(true)}
        >
          <Trash2 size={15} aria-hidden />
          {t('db.deleteProperty')}
        </button>
      )}
      <Dialog
        open={!!convertTo}
        onOpenChange={(o) => !o && setConvertTo(null)}
        title={t('db.convertTitle', { name: prop.name })}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setConvertTo(null)}>{t('common.cancel')}</Button>
            <Button
              variant={convertTo?.cleared ? 'danger' : 'primary'}
              onClick={() => void runConvert()}
            >
              {t('db.convertConfirm')}
            </Button>
          </>
        }
      >
        <p className="text-ui-body text-secondary">
          {convertTo &&
            (convertTo.cleared > 0
              ? t('db.convertClears', {
                  type: typeLabel(convertTo.type),
                  count: convertTo.cleared,
                  total: convertTo.total,
                })
              : t('db.convertKeeps', { type: typeLabel(convertTo.type) }))}
        </p>
      </Dialog>
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('db.deletePropertyTitle', { name: prop.name })}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Button>
            <Button variant="danger" onClick={() => void remove()}>
              {t('db.deleteProperty')}
            </Button>
          </>
        }
      >
        <p className="text-ui-body text-secondary">{t('db.deletePropertyBody')}</p>
      </Dialog>
    </div>
  );
}

/** DB-02 선택 옵션: 이름·색(태그 색 9종)·(상태) 그룹·순서·삭제·추가. 바꿀 때마다 options 배열 통째로 저장 */
export function OptionsEditor({
  prop,
  disabled,
  onChange,
}: {
  prop: DbPropertyDto;
  disabled?: boolean;
  onChange: (opts: (SelectOption | StatusOption)[]) => Promise<void> | void;
}) {
  const opts = optionsOf(prop);
  const status = prop.type === 'status';
  const [draft, setDraft] = useState<Record<string, string>>({});
  const set = (next: (SelectOption | StatusOption)[]) => void onChange(next);
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= opts.length) return;
    const next = [...opts];
    [next[i], next[j]] = [next[j]!, next[i]!];
    set(next);
  };
  const commitName = (o: SelectOption) => {
    const v = (draft[o.id] ?? o.name).trim();
    if (v && v !== o.name)
      set(opts.map((x) => (x.id === o.id ? { ...x, name: v.slice(0, 100) } : x)));
    setDraft((d) => {
      const { [o.id]: _x, ...rest } = d;
      return rest;
    });
  };
  return (
    <fieldset className="flex flex-col gap-1" disabled={disabled}>
      <legend className="pb-1 text-ui-caption font-semibold text-tertiary">
        {t('db.options')}
      </legend>
      <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {opts.map((o, i) => (
          <li key={o.id} className="flex items-center gap-1">
            <span aria-hidden className={`size-3 shrink-0 rounded-xs ${TAG_CLASS[o.color]}`} />
            <input
              aria-label={t('db.optionName')}
              value={draft[o.id] ?? o.name}
              maxLength={100}
              onChange={(e) => setDraft((d) => ({ ...d, [o.id]: e.target.value }))}
              onBlur={() => commitName(o)}
              onKeyDown={(e) => {
                if (!composing(e) && e.key === 'Enter') {
                  e.preventDefault();
                  commitName(o);
                }
              }}
              className="h-7 min-w-0 flex-1 rounded-sm border border-line bg-canvas px-1.5 text-ui-body focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
            />
            <select
              aria-label={t('db.optionColor', { name: o.name })}
              value={o.color}
              onChange={(e) =>
                set(
                  opts.map((x) =>
                    x.id === o.id ? { ...x, color: e.target.value as TagColor } : x,
                  ),
                )
              }
              className="h-7 w-17 rounded-sm border border-line bg-canvas text-ui-caption focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
            >
              {TAG_COLOR_LIST.map((c) => (
                <option key={c} value={c}>
                  {colorLabel(c)}
                </option>
              ))}
            </select>
            {status && 'group' in o && (
              <select
                aria-label={t('db.statusGroup', { name: o.name })}
                value={o.group}
                onChange={(e) =>
                  set(
                    opts.map((x) =>
                      x.id === o.id ? { ...x, group: e.target.value as StatusOption['group'] } : x,
                    ),
                  )
                }
                className="h-7 w-16 rounded-sm border border-line bg-canvas text-ui-caption focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
              >
                {(['todo', 'in_progress', 'done'] as const).map((g) => (
                  <option key={g} value={g}>
                    {t(`db.statusGroup.${g}`)}
                  </option>
                ))}
              </select>
            )}
            <IconButton
              size={24}
              label={t('db.optionUp', { name: o.name })}
              icon={<ArrowUp size={13} aria-hidden />}
              disabled={i === 0}
              onClick={() => move(i, -1)}
            />
            <IconButton
              size={24}
              label={t('db.optionDown', { name: o.name })}
              icon={<ArrowDown size={13} aria-hidden />}
              disabled={i === opts.length - 1}
              onClick={() => move(i, 1)}
            />
            <IconButton
              size={24}
              label={t('db.optionDelete', { name: o.name })}
              icon={<Trash2 size={13} aria-hidden />}
              onClick={() => set(opts.filter((x) => x.id !== o.id))}
            />
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() =>
          set([
            ...opts,
            {
              id: newOptionId(),
              name: t('db.optionDefaultName', { n: opts.length + 1 }),
              color: nextColor(opts.length),
              ...(status ? { group: 'todo' as const } : {}),
            },
          ])
        }
        className="flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-ui-body text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
      >
        <Plus size={14} aria-hidden />
        {t('db.optionAdd')}
      </button>
    </fieldset>
  );
}

export const editableType = (type: DbPropertyType) => !isReadonlyType(type);
