import type { QuickSearchItem } from '@libro/shared';
import { CommandDialog, cn } from '@libro/ui';
import { ArrowRight, FileText, Search } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQuickSearch } from '../../api/search';
import { t } from '../../i18n';
import { composing, shortcutLabel } from '../../lib/keys';
import { isDesktop, openPageInNewWindow } from '../../lib/platform/desktop';
import { useDebounced } from '../sharing/SubjectSearch';
import { Highlighted, pathText } from './Highlight';
import { dbPrefix } from '../../lib/pageTitle';
import { PageIconGlyph } from '../pages/PageIconGlyph';

/**
 * SRCH-01 빠른 검색 (Ctrl/Cmd+K·P, 06 §5.7): 입력 전에는 최근 방문 10개, 150ms 뒤 제목 검색,
 * ↑↓ Enter 열기, Ctrl/Cmd+Enter 새 탭(데스크톱은 새 창), 마지막 줄 "전체 검색에서 보기"
 */
export function QuickSearch({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title={t('search.quick')}>
      {open && <QuickSearchBody close={() => onOpenChange(false)} />}
    </CommandDialog>
  );
}

function QuickSearchBody({ close }: { close: () => void }) {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 150);
  const res = useQuickSearch(dq, true);
  const items: QuickSearchItem[] = res.data ?? [];
  const rows = dq ? items.length + 1 : items.length; // + "전체 검색에서 보기"
  const [active, setActive] = useState(0);
  const id = useId();
  // SRCH-01 (QA5): 결과 목록이 바뀔 때마다(검색어·응답·개수) 첫 행으로. 마우스가 그 자리에 있어도
  // 실제로 움직이기 전에는(pointermove) 선택을 바꾸지 않는다.
  const listKey = `${dq}\u0000${items.map((it) => it.page.id).join(',')}`;
  useEffect(() => setActive(0), [listKey]);
  const safeActive = rows ? Math.min(active, rows - 1) : 0;
  useEffect(() => {
    document.getElementById(`${id}-${safeActive}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [safeActive, id]);

  const go = (i: number, newWindow: boolean) => {
    const it = items[i];
    if (!it) {
      if (dq) {
        close();
        nav(`/search?${new URLSearchParams({ q: dq })}`);
      }
      return;
    }
    close();
    if (newWindow) openPageInNewWindow(it.page.id);
    else nav(`/p/${it.page.id}`);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown' && rows) {
      e.preventDefault();
      setActive((a) => (Math.min(a, rows - 1) + 1) % rows);
    } else if (e.key === 'ArrowUp' && rows) {
      e.preventDefault();
      setActive((a) => (Math.min(a, rows - 1) - 1 + rows) % rows);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(safeActive, e.ctrlKey || e.metaKey);
    }
  };
  return (
    <>
      <div className="flex h-13 shrink-0 items-center gap-3 border-b border-line px-4">
        <Search aria-hidden size={18} className="shrink-0 text-tertiary" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-label={t('search.quick')}
          aria-activedescendant={rows ? `${id}-${safeActive}` : undefined}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder={t('search.placeholder')}
          className="h-10 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1 text-ui-input-lg text-primary outline-none focus-visible:outline-solid placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {!dq && (
          <p className="m-0 px-3 pt-2 pb-1 text-ui-caption font-semibold text-tertiary">
            {t('search.recent')}
          </p>
        )}
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={dq ? t('search.results') : t('search.recent')}
          className="m-0 list-none p-0"
        >
          {items.map((it, i) => (
            <li
              key={it.page.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === safeActive}
              onPointerMove={() => i !== safeActive && setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => go(i, e.ctrlKey || e.metaKey)}
              className={cn(
                'flex h-11 cursor-pointer items-center gap-3 rounded-sm px-3',
                // 06 §5.7 = 메뉴 공통 선택 표시 (M3 검토 H2)
                i === safeActive && 'menu-selected',
              )}
            >
              <span
                aria-hidden
                className="inline-flex size-5 shrink-0 items-center justify-center text-tertiary"
              >
                <PageIconGlyph icon={it.page.icon} size={18} fallback={<FileText size={16} />} />
              </span>
              <span className="min-w-0 shrink truncate text-ui-body text-primary">
                {dbPrefix(it.page) && <span className="text-secondary">{dbPrefix(it.page)}</span>}
                <Highlighted
                  text={it.page.title || t('page.untitled')}
                  matches={it.page.title ? it.titleMatches : []}
                />
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-ui-caption',
                  i === safeActive ? 'text-secondary' : 'text-tertiary',
                )}
              >
                {pathText(it.path, it.page.teamspace)}
              </span>
            </li>
          ))}
          {dq && (
            <li
              id={`${id}-${items.length}`}
              role="option"
              aria-selected={safeActive === items.length}
              onPointerMove={() => safeActive !== items.length && setActive(items.length)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => go(items.length, false)}
              className={cn(
                'flex h-11 cursor-pointer items-center gap-3 rounded-sm px-3 text-ui-body text-secondary',
                safeActive === items.length && 'menu-selected',
              )}
            >
              <ArrowRight aria-hidden size={16} className="shrink-0" />
              {t('search.viewAll', { q: dq })}
            </li>
          )}
        </ul>
        <p
          role="status"
          aria-live="polite"
          className={cn('m-0 px-3 py-3 text-ui-body text-tertiary', items.length && 'sr-only')}
        >
          {res.isFetching && !items.length
            ? t('app.loading')
            : dq
              ? items.length
                ? t('share.results', { count: items.length })
                : t('search.noTitle')
              : items.length
                ? ''
                : t('search.noRecent')}
        </p>
      </div>
      <p className="m-0 shrink-0 border-t border-line bg-subtle px-4 py-2 text-ui-caption text-tertiary">
        {t('search.hint', {
          newWin: `${shortcutLabel('Ctrl+Enter')} ${isDesktop() ? t('search.newWindow') : t('search.newTab')}`,
        })}
      </p>
    </>
  );
}
