import type { PageDto, PageIcon, PageLocation } from '@libro/shared';
import { Dialog, cn, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { FileText, Lock, Users } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useBootstrap } from '../../api/queries';
import { useQuickSearch } from '../../api/search';
import { errorText, t } from '../../i18n';
import { composing } from '../../lib/keys';
import { pathText } from '../search/Highlight';
import { useDebounced } from '../sharing/SubjectSearch';
import { requestMove } from './actions';
import { PageIconGlyph } from '../pages/PageIconGlyph';

/** QA B2 페이지 메뉴 "이동": 위치(팀스페이스·개인 공간)나 페이지를 검색해 고른다 → 같은 이동 미리보기·확인(PAGE-04) */
export function MoveToDialog({ page, onClose }: { page: PageDto; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const boot = useBootstrap().data;
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 150);
  const res = useQuickSearch(dq, true);
  const id = useId();
  type Row = {
    key: string;
    label: string;
    detail: string;
    icon: 'ts' | 'private' | 'page';
    pageIcon?: PageIcon | null;
    to: PageLocation;
  };
  const places: Row[] = [
    ...(boot?.teamspaces ?? [])
      .filter((x) => x.myRole && !x.archived && x.name.includes(dq))
      .map((x) => ({
        key: `ts:${x.id}`,
        label: x.name,
        detail: t('move.toTop'),
        icon: 'ts' as const,
        to: { teamspaceId: x.id },
      })),
    ...(t('shell.private').includes(dq)
      ? [
          {
            key: 'private',
            label: t('shell.private'),
            detail: t('move.toTop'),
            icon: 'private' as const,
            to: { private: true as const },
          },
        ]
      : []),
  ];
  const pages: Row[] = (res.data ?? [])
    .filter(
      (x) =>
        x.page.id !== page.id &&
        x.page.id !== page.parentId &&
        x.page.kind !== 'row' &&
        !x.path.some((p) => !p.hidden && p.id === page.id),
    )
    .map((x) => ({
      key: x.page.id,
      label: x.page.title || t('page.untitled'),
      detail: pathText(x.path, x.page.teamspace),
      icon: 'page' as const,
      pageIcon: x.page.icon,
      to: { parentId: x.page.id },
    }));
  const rows = [...places, ...pages];
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [dq]);
  const pick = (r: Row) => {
    onClose();
    requestMove(qc, { pageId: page.id, title: page.title, to: r.to })
      .then((o) => {
        if (o.kind === 'moved') toast.show({ message: t('move.done', { where: r.label }) });
        if (o.kind === 'blocked') toast.show({ message: t('move.blocked'), tone: 'danger' });
        if (o.kind === 'hidden')
          toast.show({ message: t('move.hidden', { count: o.count }), tone: 'danger' });
      })
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e) || !rows.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % rows.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + rows.length) % rows.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = rows[active];
      if (r) pick(r);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('move.title', { title: page.title || t('page.untitled') })}
      description={t('move.pickDesc')}
      closeLabel={t('common.close')}
      size="md"
    >
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-label={t('move.search')}
        aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKey}
        placeholder={t('move.search')}
        className="h-9 w-full rounded-sm border border-line-strong bg-canvas px-2.5 text-ui-body text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-focus"
      />
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label={t('move.targets')}
        className="m-0 mt-2 max-h-80 list-none overflow-y-auto p-0"
      >
        {rows.map((r, i) => (
          <li
            key={r.key}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(r)}
            className={cn(
              'flex h-11 cursor-pointer items-center gap-2 rounded-sm px-2',
              i === active && 'menu-selected',
            )}
          >
            <span
              aria-hidden
              className="inline-flex size-5 shrink-0 items-center justify-center text-tertiary"
            >
              {r.icon === 'ts' ? (
                <Users size={14} />
              ) : r.icon === 'private' ? (
                <Lock size={14} />
              ) : (
                <PageIconGlyph icon={r.pageIcon} size={16} fallback={<FileText size={14} />} />
              )}
            </span>
            <span className="min-w-0 shrink truncate text-ui-body text-primary">{r.label}</span>
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-ui-caption',
                i === active ? 'text-secondary' : 'text-tertiary',
              )}
            >
              {r.detail}
            </span>
          </li>
        ))}
      </ul>
      {/* M3 검토 M11: 결과 수를 스크린리더에 알린다 (영역은 미리 둔다) */}
      <p
        role="status"
        aria-live="polite"
        className={rows.length ? 'sr-only' : 'm-0 mt-2 text-ui-body text-tertiary'}
      >
        {res.isFetching && !rows.length
          ? t('app.loading')
          : rows.length
            ? t('share.results', { count: rows.length })
            : t('search.none')}
      </p>
    </Dialog>
  );
}
