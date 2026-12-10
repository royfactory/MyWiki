import { Avatar, cn } from '@libro/ui';
import { Building2, Users } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useGroups } from '../../api/groups';
import { useUserSearch } from '../../api/teamspaces';
import { t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { composing } from '../../lib/keys';

/** 고른 대상 (사람·그룹·워크스페이스 전체) */
export interface PickedSubject {
  type: 'user' | 'group' | 'workspace';
  id: string;
  name: string;
  avatarUrl: string | null;
  detail: string | null;
}

/** 입력이 멈춘 뒤 ms 지나서 값을 바꾼다 */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * 사람·그룹 검색 (WS-04, PERM-02): 공유 대화상자·팀스페이스 멤버 추가에서 쓴다.
 * combobox + listbox, ↑↓ Enter, 한글 조합 중 Enter 무시
 */
export function SubjectSearch({
  label,
  placeholder,
  onPick,
  exclude,
  groups = true,
  workspace,
  autoFocus,
}: {
  label: string;
  placeholder?: string;
  onPick: (s: PickedSubject) => void;
  exclude?: Set<string>;
  groups?: boolean;
  /** 워크스페이스 전체 대상 (이름) */
  workspace?: { id: string; name: string } | null;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 150);
  const users = useUserSearch(dq);
  const grp = useGroups(dq, groups && dq.length > 0);
  const [active, setActive] = useState(0);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const items: PickedSubject[] = dq
    ? [
        ...(workspace && workspace.name.includes(dq)
          ? [
              {
                type: 'workspace' as const,
                id: workspace.id,
                name: workspace.name,
                avatarUrl: null,
                detail: t('share.everyone'),
              },
            ]
          : []),
        ...(groups ? (grp.data ?? []) : []).map((g) => ({
          type: 'group' as const,
          id: g.id,
          name: g.name,
          avatarUrl: null,
          detail: t('teamspace.groupMembers', { count: g.memberCount }),
        })),
        ...(users.data ?? []).map((u) => ({
          type: 'user' as const,
          id: u.id,
          name: u.name,
          avatarUrl: u.avatarUrl,
          detail: u.department ?? u.email,
        })),
      ].filter((s) => !exclude?.has(s.id))
    : [];
  useEffect(() => setActive(0), [dq]);
  const pick = (s: PickedSubject) => {
    onPick(s);
    setQ('');
    inputRef.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[active];
      if (it) pick(it);
    } else if (e.key === 'Escape' && q) {
      e.stopPropagation();
      setQ('');
    }
  };
  const loading = !!dq && (users.isFetching || grp.isFetching);
  return (
    <div className="relative">
      <label htmlFor={`${listId}-input`} className="sr-only">
        {label}
      </label>
      <input
        id={`${listId}-input`}
        ref={inputRef}
        role="combobox"
        aria-expanded={!!dq}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
        autoFocus={autoFocus}
        value={q}
        placeholder={placeholder}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKey}
        className="h-8 w-full rounded-sm border border-line-strong bg-canvas px-2.5 text-ui-body text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-focus"
      />
      {dq && (
        <div className="absolute inset-x-0 top-9 z-10 overflow-hidden rounded-lg bg-canvas shadow-menu">
          <ul
            id={listId}
            role="listbox"
            aria-label={label}
            className="m-0 max-h-60 list-none overflow-y-auto p-1"
          >
            {items.map((s, i) => (
              <li
                key={`${s.type}:${s.id}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(s)}
                className={cn(
                  'flex h-10 cursor-pointer items-center gap-2 rounded-sm px-2',
                  i === active && 'menu-selected',
                )}
              >
                <SubjectIcon s={s} size={24} />
                <span className="min-w-0 flex-1 truncate text-ui-body text-primary">{s.name}</span>
                {s.detail && (
                  <span
                    className={cn(
                      'truncate text-ui-caption',
                      i === active ? 'text-secondary' : 'text-tertiary',
                    )}
                  >
                    {s.detail}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p
            role="status"
            aria-live="polite"
            className={cn('m-0 px-3 py-2 text-ui-body-sm text-tertiary', items.length && 'sr-only')}
          >
            {loading && !items.length
              ? t('app.loading')
              : items.length
                ? t('share.results', { count: items.length })
                : t('share.noResults')}
          </p>
        </div>
      )}
    </div>
  );
}

export function SubjectIcon({
  s,
  size = 32,
}: {
  s: { type: string; id: string; name: string; avatarUrl: string | null };
  size?: 24 | 32;
}) {
  if (s.type === 'user')
    return <Avatar userId={s.id} name={s.name} src={avatarSrc(s.avatarUrl)} size={size} />;
  const Icon = s.type === 'group' ? Users : Building2;
  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-subtle text-secondary"
    >
      <Icon size={size === 24 ? 14 : 16} />
    </span>
  );
}
