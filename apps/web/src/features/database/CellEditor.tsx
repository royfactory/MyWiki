import {
  cellSchemaFor,
  type CellValue,
  type DbPropertyDto,
  type SelectOption,
  type StatusOption,
  type UserRef,
} from '@libro/shared';
import { cn } from '@libro/ui';
import { Check, Plus, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useUserSearch } from '../../api/teamspaces';
import { t } from '../../i18n';
import { composing } from '../../lib/keys';
import { useSession } from '../../stores/session';
import { PersonChip, Tag } from './CellView';
import {
  asIds,
  isDateValue,
  isoToZonedInput,
  nextColor,
  newOptionId,
  options,
  zonedInputToIso,
} from './format';

// DB-03 셀 편집기: Enter 확정, Esc 취소, Tab 확정 후 다음 셀. 한글 조합 중에는 키를 처리하지 않는다

export type Move = 'next' | 'prev' | 'down' | null;

export interface CellEditorProps {
  prop: DbPropertyDto;
  value: CellValue;
  users: Record<string, UserRef>;
  /** 확정 (값이 같으면 부르는 쪽이 쓰지 않는다) */
  onCommit: (value: CellValue, move: Move) => void;
  onCancel: () => void;
  /** 선택 옵션 새로 만들기 (속성 편집 권한) */
  onCreateOption?: (opt: SelectOption | StatusOption) => Promise<void>;
  /** 접근 가능한 이름 (예: "상태 편집: 회의록") */
  label: string;
  /** 편집기 첫 글자 (셀에서 바로 타이핑해 시작) */
  initialText?: string;
}

export function CellEditor(p: CellEditorProps) {
  switch (p.prop.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      return <OptionEditor {...p} />;
    case 'person':
      return <PersonEditor {...p} />;
    case 'date':
      return <DateEditor {...p} />;
    default:
      return <TextEditor {...p} />;
  }
}

const panel =
  'rounded-sm bg-canvas text-ui-body text-primary shadow-menu outline-2 outline-solid outline-focus';

/** Tab·Shift+Tab·Enter·Esc 공통 (true면 처리함) */
function navKey(
  e: KeyboardEvent,
  commit: (move: Move) => void,
  cancel: () => void,
  enter = true,
): boolean {
  if (composing(e)) return false;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancel();
    return true;
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    e.stopPropagation();
    commit(e.shiftKey ? 'prev' : 'next');
    return true;
  }
  if (enter && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    commit('down');
    return true;
  }
  return false;
}

// ── 텍스트·숫자·URL ─────────────────────────────────────

function TextEditor({ prop, value, onCommit, onCancel, label, initialText }: CellEditorProps) {
  const isNum = prop.type === 'number';
  const [text, setText] = useState(
    initialText ?? (value === null || value === undefined ? '' : String(value)),
  );
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const errId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, []);
  const parse = (): CellValue | undefined => {
    const s = text.trim();
    if (isNum) {
      if (!s) return null;
      const n = Number(s.replace(/,/g, '').replace(/%$/, ''));
      if (!Number.isFinite(n)) {
        setError(t('db.invalidNumber'));
        return undefined;
      }
      return n;
    }
    const v = prop.type === 'title' ? text : s || null;
    const ok = cellSchemaFor(prop.type).safeParse(v);
    if (!ok.success) {
      setError(prop.type === 'url' ? t('db.invalidUrl') : t('db.invalidValue'));
      return undefined;
    }
    return v;
  };
  const commit = (move: Move) => {
    const v = parse();
    if (v !== undefined) onCommit(v, move);
  };
  return (
    <div className={cn(panel, 'min-w-full p-0')}>
      <input
        ref={ref}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        inputMode={isNum ? 'decimal' : prop.type === 'url' ? 'url' : undefined}
        value={text}
        maxLength={prop.type === 'title' ? 2000 : 10_000}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => navKey(e, commit, onCancel)}
        onBlur={(e) => {
          if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null))
            commit(null);
        }}
        className={cn(
          'h-9 w-full min-w-50 bg-transparent px-2 outline-none',
          isNum && 'text-right tabular-nums',
        )}
      />
      {error && (
        <p id={errId} role="alert" className="px-2 pb-1 text-ui-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

// ── 선택·다중 선택·상태 ─────────────────────────────────

function OptionEditor({
  prop,
  value,
  onCommit,
  onCancel,
  onCreateOption,
  label,
  initialText,
}: CellEditorProps) {
  const multi = prop.type === 'multi_select';
  const [query, setQuery] = useState(initialText ?? '');
  const [picked, setPicked] = useState<string[]>(asIds(value));
  const [active, setActive] = useState(0);
  const listId = useId();
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const all = options(prop);
  const q = query.trim().toLowerCase();
  const shown = q ? all.filter((o) => o.name.toLowerCase().includes(q)) : all;
  const canCreate =
    !!onCreateOption &&
    !!q &&
    !all.some((o) => o.name.toLowerCase() === q) &&
    prop.type !== 'status';
  const items: ({ kind: 'opt'; o: SelectOption } | { kind: 'create' })[] = [
    ...shown.map((o) => ({ kind: 'opt' as const, o })),
    ...(canCreate ? [{ kind: 'create' as const }] : []),
  ];
  const commitMulti = (move: Move, ids = picked) => {
    if (done.current) return;
    done.current = true;
    onCommit(ids.length ? ids : null, move);
  };
  const choose = async (i: number) => {
    const it = items[i];
    if (!it) return;
    let id: string;
    if (it.kind === 'create') {
      const opt = {
        id: newOptionId(),
        name: query.trim().slice(0, 100),
        color: nextColor(all.length),
      };
      await onCreateOption!(opt);
      id = opt.id;
      setQuery('');
    } else id = it.o.id;
    if (!multi) {
      done.current = true;
      onCommit(id === asIds(value)[0] ? null : id, null);
      return;
    }
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(items.length - 1, a + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (multi && !q && !items[active]) commitMulti('down');
      else void choose(active);
      return;
    }
    if (e.key === 'Backspace' && !query && multi && picked.length) {
      setPicked((c) => c.slice(0, -1));
      return;
    }
    navKey(
      e,
      (m) => (multi ? commitMulti(m) : ((done.current = true), onCommit(value, m))),
      () => {
        done.current = true;
        onCancel();
      },
      false,
    );
  };
  const activeId = items[active] ? `${listId}-${active}` : undefined;
  return (
    <div
      className={cn(panel, 'w-70')}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !done.current) {
          if (multi) commitMulti(null);
          else {
            done.current = true;
            onCancel();
          }
        }
      }}
    >
      {multi && picked.length > 0 && (
        <div className="flex flex-wrap gap-1 border-b border-line p-2">
          {picked.map((id) => {
            const o = all.find((x) => x.id === id);
            return o ? (
              <span key={id} className="inline-flex items-center">
                <Tag name={o.name} color={o.color} />
                <button
                  type="button"
                  aria-label={t('db.removeValue', { name: o.name })}
                  onClick={() => setPicked((c) => c.filter((x) => x !== id))}
                  className="ml-0.5 rounded-xs p-0.5 text-tertiary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <X size={12} aria-hidden />
                </button>
              </span>
            ) : null;
          })}
        </div>
      )}
      <input
        ref={ref}
        role="combobox"
        aria-label={label}
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-autocomplete="list"
        placeholder={onCreateOption ? t('db.optionSearchOrCreate') : t('db.optionSearch')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKey}
        className="h-9 w-full border-b border-line bg-transparent px-2 outline-none placeholder:text-placeholder"
      />
      <ul
        id={listId}
        role="listbox"
        aria-multiselectable={multi || undefined}
        aria-label={prop.name}
        className="max-h-64 overflow-y-auto p-1"
      >
        {items.map((it, i) => {
          const selected = it.kind === 'opt' && (multi ? picked : asIds(value)).includes(it.o.id);
          return (
            <li
              key={it.kind === 'opt' ? it.o.id : '__create'}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={selected}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => void choose(i)}
              className={cn(
                'relative flex h-8 cursor-default items-center gap-2 rounded-sm px-2',
                i === active && 'menu-selected',
              )}
            >
              {it.kind === 'opt' ? (
                <>
                  <Tag name={it.o.name} color={it.o.color} dot={prop.type === 'status'} />
                  <span className="flex-1" />
                  {selected && <Check size={14} aria-hidden className="text-secondary" />}
                </>
              ) : (
                <>
                  <Plus size={14} aria-hidden className="text-secondary" />
                  <span className="truncate">{t('db.optionCreate', { name: query.trim() })}</span>
                </>
              )}
            </li>
          );
        })}
        {!items.length && <li className="px-2 py-1.5 text-tertiary">{t('db.optionNone')}</li>}
      </ul>
    </div>
  );
}

// ── 사람 ────────────────────────────────────────────────

function PersonEditor({ prop, value, users, onCommit, onCancel, label }: CellEditorProps) {
  const me = useSession((s) => s.me);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>(asIds(value));
  const [known, setKnown] = useState<Record<string, UserRef>>(users);
  const [active, setActive] = useState(0);
  const listId = useId();
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const search = useUserSearch(query).data;
  const list: UserRef[] = useMemo(() => {
    if (query.trim()) return search ?? [];
    return me ? [{ id: me.id, name: me.name, avatarUrl: me.avatarUrl }] : [];
  }, [query, search, me]);
  const commit = (move: Move) => {
    if (done.current) return;
    done.current = true;
    onCommit(picked.length ? picked : null, move);
  };
  const toggle = (u: UserRef) => {
    setKnown((k) => ({ ...k, [u.id]: u }));
    setPicked((c) => (c.includes(u.id) ? c.filter((x) => x !== u.id) : [...c, u.id]));
  };
  return (
    <div
      className={cn(panel, 'w-75')}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit(null);
      }}
    >
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b border-line p-2">
          {picked.map((id) => (
            <span key={id} className="inline-flex items-center gap-0.5">
              <PersonChip id={id} user={known[id]} />
              <button
                type="button"
                aria-label={t('db.removeValue', { name: known[id]?.name ?? '' })}
                onClick={() => setPicked((c) => c.filter((x) => x !== id))}
                className="rounded-xs p-0.5 text-tertiary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X size={12} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        ref={ref}
        role="combobox"
        aria-label={label}
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={list[active] ? `${listId}-${active}` : undefined}
        placeholder={t('db.personSearch')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(list.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter' && list[active]) {
            e.preventDefault();
            e.stopPropagation();
            toggle(list[active]);
          } else
            navKey(e, commit, () => {
              done.current = true;
              onCancel();
            });
        }}
        className="h-9 w-full border-b border-line bg-transparent px-2 outline-none placeholder:text-placeholder"
      />
      <ul
        id={listId}
        role="listbox"
        aria-multiselectable
        aria-label={prop.name}
        className="max-h-64 overflow-y-auto p-1"
      >
        {list.map((u, i) => (
          <li
            key={u.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={picked.includes(u.id)}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setActive(i)}
            onClick={() => toggle(u)}
            className={cn(
              'relative flex h-8 cursor-default items-center gap-2 rounded-sm px-2',
              i === active && 'menu-selected',
            )}
          >
            <PersonChip id={u.id} user={u} />
            {u.id === me?.id && (
              <span
                className={cn('text-ui-caption', i === active ? 'text-secondary' : 'text-tertiary')}
              >
                {t('db.me')}
              </span>
            )}
            <span className="flex-1" />
            {picked.includes(u.id) && <Check size={14} aria-hidden className="text-secondary" />}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── 날짜 ────────────────────────────────────────────────

// 시각은 사용자 프로필 시간대 벽시계로 보이고 받는다 (lib/format)
const toInput = (s: string | null | undefined, time: boolean) => {
  if (!s) return '';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!time) return dateOnly ? s : isoToZonedInput(s).slice(0, 10);
  return dateOnly ? `${s}T09:00` : isoToZonedInput(s);
};
const fromInput = (s: string, time: boolean): string | null => {
  if (!s) return null;
  return time ? zonedInputToIso(s) : s;
};

function DateEditor({ prop, value, onCommit, onCancel, label }: CellEditorProps) {
  const time = !!prop.config.includeTime;
  const withEnd = !!prop.config.withEnd;
  const cur = isDateValue(value) ? value : null;
  const [start, setStart] = useState(toInput(cur?.start, time));
  const [end, setEnd] = useState(toInput(cur?.end ?? null, time));
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const commit = (move: Move) => {
    if (done.current) return;
    done.current = true;
    const s = fromInput(start, time);
    const e = withEnd ? fromInput(end, time) : null;
    onCommit(s ? { start: s, ...(e ? { end: e } : {}) } : null, move);
  };
  const type = time ? 'datetime-local' : 'date';
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(panel, 'flex w-70 flex-col gap-2 p-2')}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit(null);
      }}
      onKeyDown={(e) =>
        navKey(e, commit, () => {
          done.current = true;
          onCancel();
        })
      }
    >
      <label className="flex flex-col gap-1 text-ui-caption text-secondary">
        {withEnd ? t('db.dateStart') : prop.name}
        <input
          ref={ref}
          type={type}
          value={start}
          onChange={(e) => setStart(e.target.value)}
          className="h-8 rounded-sm border border-line-strong bg-canvas px-2 text-ui-body text-primary focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
        />
      </label>
      {withEnd && (
        <label className="flex flex-col gap-1 text-ui-caption text-secondary">
          {t('db.dateEnd')}
          <input
            type={type}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            className="h-8 rounded-sm border border-line-strong bg-canvas px-2 text-ui-body text-primary focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
          />
        </label>
      )}
      <div className="flex justify-between">
        <button
          type="button"
          onClick={() => {
            setStart('');
            setEnd('');
            done.current = true;
            onCommit(null, null);
          }}
          className="h-7 rounded-sm px-2 text-ui-caption text-secondary hover:bg-muted focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
        >
          {t('db.clear')}
        </button>
        <button
          type="button"
          onClick={() => commit(null)}
          className="h-7 rounded-sm bg-action-primary px-2.5 text-ui-caption font-semibold text-on-brand hover:bg-action-primary-hover focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          {t('db.done')}
        </button>
      </div>
    </div>
  );
}
