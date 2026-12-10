import type { TrashItem } from '@libro/shared';
import { Avatar, Button, Dialog, Skeleton, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { FileText, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { purgeTrash, restoreTrash, useTrash } from '../../api/trash';
import { errorText, LOCALE, t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useDebounced } from '../sharing/SubjectSearch';

// VER-04 휴지통: 삭제한 묶음의 루트, 검색·삭제자·시각·영구 삭제 예정일, 복원·영구 삭제(확인)

export const when = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
const day = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' }).format(new Date(iso));

export function useTrashActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  return {
    restore: (it: { pageId: string }, open = false) =>
      restoreTrash(qc, it.pageId)
        .then((r) => {
          toast.show({
            message: r.restoredToOrigin ? t('trash.restored') : t('trash.restoredElsewhere'),
            action: { label: t('trash.open'), onClick: () => nav(`/p/${it.pageId}`) },
          });
          if (open) nav(`/p/${it.pageId}`);
        })
        .catch(fail),
    purge: (it: { pageId: string }) =>
      purgeTrash(qc, it.pageId)
        .then((r) => toast.show({ message: t('trash.purged', { count: r.count }) }))
        .catch(fail),
  };
}

export function TrashPage() {
  useDocumentTitle(t('shell.trash'));
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 200);
  const list = useTrash(dq);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [purging, setPurging] = useState<TrashItem | null>(null);
  const actions = useTrashActions();
  // M3 검토 H5: 복원·영구 삭제로 행이 사라지면 같은 자리의 다음 행(없으면 제목)으로 포커스
  const listRef = useRef<HTMLUListElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusAfter = (index: number) =>
    setTimeout(() =>
      requestAnimationFrame(() => {
        const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-trash-row]');
        const row = rows?.length ? rows[Math.min(index, rows.length - 1)] : null;
        (row?.querySelector<HTMLElement>('a') ?? titleRef.current)?.focus();
      }),
    );
  return (
    <div className="mx-auto w-full max-w-220 px-6 py-10">
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="m-0 text-ui-title-lg font-bold text-primary outline-none"
      >
        {t('shell.trash')}
      </h1>
      <p className="mt-1 text-ui-body-sm text-secondary">{t('trash.desc')}</p>
      <div className="relative mt-4 max-w-90">
        <Search
          aria-hidden
          size={14}
          className="pointer-events-none absolute top-2.5 left-2.5 text-tertiary"
        />
        <label htmlFor="trash-q" className="sr-only">
          {t('trash.search')}
        </label>
        <input
          id="trash-q"
          type="search"
          value={q}
          placeholder={t('trash.search')}
          onChange={(e) => setQ(e.target.value)}
          className="h-8 w-full rounded-sm border border-line-strong bg-canvas pr-2.5 pl-8 text-ui-body text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-focus"
        />
      </div>
      {list.isPending ? (
        <div aria-busy="true" className="mt-4 flex flex-col gap-2">
          <Skeleton height={52} />
          <Skeleton height={52} />
        </div>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-ui-body text-danger">
          {errorText(list.error)}
        </p>
      ) : !items.length ? (
        <p className="mt-8 text-center text-ui-body text-tertiary">
          {dq ? t('trash.noMatch') : t('trash.empty')}
        </p>
      ) : (
        <ul
          ref={listRef}
          aria-label={t('shell.trash')}
          className="mt-4 flex list-none flex-col divide-y divide-line p-0"
        >
          {items.map((it, i) => (
            <li
              key={it.pageId}
              data-trash-row
              // M3 검토 M8: 좁은 화면에서는 버튼이 다음 줄로
              className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 py-2"
            >
              <span
                aria-hidden
                className="inline-flex size-6 shrink-0 items-center justify-center text-tertiary"
              >
                {it.icon?.type === 'emoji' ? it.icon.value : <FileText size={16} />}
              </span>
              <div className="min-w-0 flex-1 basis-[calc(100%-36px)] sm:basis-0">
                <Link
                  to={`/trash/${it.pageId}`}
                  className="block truncate text-ui-body font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {it.title || t('page.untitled')}
                  {it.descendantCount > 0 && (
                    <span className="ml-1 font-normal text-tertiary">
                      {t('trash.withChildren', { count: it.descendantCount })}
                    </span>
                  )}
                </Link>
                <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 text-ui-caption text-tertiary">
                  {it.teamspace && <span>{it.teamspace.name}</span>}
                  <span className="inline-flex items-center gap-1">
                    {it.deletedBy && (
                      <Avatar
                        userId={it.deletedBy.id}
                        name={it.deletedBy.name}
                        src={avatarSrc(it.deletedBy.avatarUrl)}
                        size={20}
                      />
                    )}
                    {t('trash.deletedBy', {
                      name: it.deletedBy?.name ?? t('noti.someone'),
                      when: when(it.deletedAt),
                    })}
                  </span>
                  <span>{t('trash.purgeAt', { date: day(it.purgeAt) })}</span>
                </p>
              </div>
              <div className="ml-9 flex gap-2 sm:ml-0">
                <Button
                  size="sm"
                  onClick={() => void actions.restore(it).then(() => focusAfter(i))}
                >
                  <RotateCcw aria-hidden size={14} />
                  {t('trash.restore')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('trash.purgeOf', { title: it.title || t('page.untitled') })}
                  onClick={() => setPurging(it)}
                >
                  <Trash2 aria-hidden size={14} />
                  <span className="hidden sm:inline">{t('trash.purge')}</span>
                </Button>
              </div>
            </li>
          ))}
          {list.hasNextPage && (
            <li className="py-2">
              <Button
                size="sm"
                variant="ghost"
                block
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t('tree.loadMore')}
              </Button>
            </li>
          )}
        </ul>
      )}
      {purging && (
        <PurgeDialog
          item={purging}
          onClose={() => setPurging(null)}
          onConfirm={() => {
            const i = items.findIndex((x) => x.pageId === purging.pageId);
            void actions.purge(purging).then(() => focusAfter(Math.max(0, i)));
          }}
        />
      )}
    </div>
  );
}

export function PurgeDialog({
  item,
  onClose,
  onConfirm,
}: {
  item: { title: string; descendantCount: number };
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('trash.purgeTitle', { title: item.title || t('page.untitled') })}
      description={
        item.descendantCount
          ? t('trash.purgeDescChildren', { count: item.descendantCount })
          : t('trash.purgeDesc')
      }
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="danger"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {t('trash.purge')}
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
