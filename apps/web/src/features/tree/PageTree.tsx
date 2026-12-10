import type { FavoriteItem, TreeItem } from '@libro/shared';
import { useIoDialogs } from '../io/common';
import { IconButton, Menu, useToast, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Database, FileText, MoreHorizontal, Plus } from 'lucide-react';
import { useLayoutEffect, useRef, type DragEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { TreeScope } from '../../api/keys';
import { useTreeChildren } from '../../api/pages';
import { useFavorites } from '../../api/personal';
import { errorText, t } from '../../i18n';
import { appUrl } from '../../lib/basePath';
import { useCurrentPage, useTreeMenu, useTreeStore } from '../../stores/tree';
import {
  duplicate,
  newPage,
  requestMove,
  toggleFavorite,
  trash,
  type MoveRequest,
} from './actions';
import { blockDragOver, blockDrop } from './blockDrop';
import { dropPosition, PAGE_MIME, useTreeDnd } from './dnd';
import { useBlockDrag } from '../../stores/blockDrag';
import { ensureTabStop, focusItem, onTreeKeyDown } from './keyboard';
import { pageLockLabels, TreeRow, treeItemName } from './TreeRow';
import { newDatabase, openCsvImport } from '../database/actions';
import { PageIconGlyph } from '../pages/PageIconGlyph';

/** 트리 하나 (role="tree"). 안의 행은 role="treeitem" + aria-level·aria-expanded, roving tabindex */
export function Tree({ label, children }: { label: string; children: ReactNode }) {
  const nav = useNavigate();
  const setExpanded = useTreeStore((s) => s.setExpanded);
  const ref = useRef<HTMLUListElement>(null);
  // 트리마다 Tab 진입점 하나 (렌더마다 확인: 항목이 나중에 불러와져도)
  useLayoutEffect(() => {
    if (ref.current) ensureTabStop(ref.current);
  });
  return (
    <ul
      ref={ref}
      role="tree"
      aria-label={label}
      className="flex flex-col gap-px"
      onFocus={(e) => {
        // 처음 들어오면 그 항목을 roving 기준으로
        if ((e.target as HTMLElement).getAttribute('role') === 'treeitem' && ref.current)
          focusItem(ref.current, e.target as HTMLElement);
      }}
      onKeyDown={(e) =>
        onTreeKeyDown(e, {
          toggle: (el, open) => el.dataset.key && setExpanded(el.dataset.key, open),
          activate: (el) => el.dataset.href && nav(el.dataset.href),
          menu: (el) => el.dataset.key && useTreeMenu.setState({ openKey: el.dataset.key }),
        })
      }
    >
      {children}
    </ul>
  );
}

export function PageIcon({
  icon,
  className,
  kind,
}: {
  icon: TreeItem['icon'];
  className?: string;
  kind?: TreeItem['kind'];
}) {
  if (icon?.type === 'emoji')
    return <span className={`text-[15px] leading-none ${className ?? ''}`}>{icon.value}</span>;
  // PAGE-02 업로드 이미지: 트리 18px 정사각 (06 §5.2)
  if (icon?.type === 'file') return <PageIconGlyph icon={icon} size={18} />;
  if (kind === 'database')
    return (
      <Database size={16} strokeWidth={1.75} className={className ?? 'text-on-sidebar-muted'} />
    );
  return <FileText size={16} strokeWidth={1.75} className={className ?? 'text-on-sidebar-muted'} />;
}

const locOf = (it: TreeItem) =>
  it.parentId
    ? { parentId: it.parentId }
    : it.teamspaceId
      ? { teamspaceId: it.teamspaceId }
      : { private: true as const };

/** 드래그해서 놓기: 행마다 같은 처리 */
export function useDropHandlers(
  dropKey: string,
  resolve: (pos: 'before' | 'after' | 'inside') => Omit<MoveRequest, 'pageId' | 'title'> | null,
  allowSiblings: boolean,
) {
  const qc = useQueryClient();
  const toast = useToast();
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    const src = useTreeDnd.getState().source;
    if (!src || !e.dataTransfer.types.includes(PAGE_MIME)) return;
    // 자기 자신·하위로는 놓을 수 없다 (서버도 PAGE_MOVE_CYCLE로 막는다)
    const srcEl = document.querySelector(`[role=treeitem][data-key="${src.pageId}"]`);
    if (srcEl && srcEl.contains(e.currentTarget)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const pos = dropPosition(e.currentTarget.getBoundingClientRect(), e.clientY, allowSiblings);
    const cur = useTreeDnd.getState().target;
    if (cur?.key !== dropKey || cur.pos !== pos)
      useTreeDnd.setState({ target: { key: dropKey, pos } });
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const { source, target } = useTreeDnd.getState();
    useTreeDnd.setState({ source: null, target: null });
    if (!source || !target || target.key !== dropKey || target.pos === 'denied') return;
    e.preventDefault();
    const where = resolve(target.pos);
    if (!where || where.to.parentId === source.pageId) return;
    requestMove(qc, { pageId: source.pageId, title: source.title, ...where })
      .then((r) => {
        if (r.kind === 'blocked') toast.show({ message: t('move.blocked'), tone: 'danger' });
        if (r.kind === 'hidden')
          toast.show({ message: t('move.hidden', { count: r.count }), tone: 'danger' });
      })
      .catch((err: unknown) => toast.show({ message: errorText(err), tone: 'danger' }));
  };
  return { onDragOver, onDrop };
}

/** 자식 페이지 목록 (지연 로딩 200개씩 + 더 보기) */
export function PageNodes({
  scope,
  parentId,
  level,
  hidden,
}: {
  scope: TreeScope;
  parentId: string | null;
  level: number;
  hidden?: boolean;
}) {
  const q = useTreeChildren(scope, parentId, !hidden);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <ul role="group" hidden={hidden} className="flex flex-col gap-px">
      {items.map((it) => (
        <PageNode key={it.id} item={it} scope={scope} level={level} />
      ))}
      {q.isPending && !hidden && (
        <li
          role="none"
          className="h-[30px] text-ui-caption leading-[30px] text-on-sidebar-muted"
          style={{ paddingLeft: 8 + 16 * level }}
        >
          {t('tree.loading')}
        </li>
      )}
      {q.isSuccess && !items.length && (
        <li
          role="none"
          className="h-[30px] text-ui-caption leading-[30px] text-on-sidebar-muted"
          style={{ paddingLeft: 8 + 16 * level }}
        >
          {t('tree.empty')}
        </li>
      )}
      {q.hasNextPage && (
        <li role="none" style={{ paddingLeft: 8 + 16 * (level - 1) }}>
          <button
            type="button"
            onClick={() => void q.fetchNextPage()}
            disabled={q.isFetchingNextPage}
            className="h-[30px] rounded-sm px-2 text-ui-caption text-on-sidebar-muted hover:bg-sidebar-hover hover:text-on-sidebar focus-visible:outline-2 focus-visible:outline-focus-sidebar"
          >
            {t('tree.loadMore')}
          </button>
        </li>
      )}
      {q.isError && (
        <li role="none" style={{ paddingLeft: 8 + 16 * level }}>
          <button
            type="button"
            onClick={() => void q.refetch()}
            className="h-[30px] text-ui-caption text-on-sidebar-muted underline"
          >
            {t('common.retry')}
          </button>
        </li>
      )}
    </ul>
  );
}

function PageNode({ item, scope, level }: { item: TreeItem; scope: TreeScope; level: number }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const expanded = useTreeStore((s) => !!s.expanded[item.id]);
  const setExpanded = useTreeStore((s) => s.setExpanded);
  const current = useCurrentPage((s) => s.pageId === item.id);
  const favs = useFavorites();
  const isFav = !!favs.data?.some((f: FavoriteItem) => f.pageId === item.id);
  const href = `/p/${item.id}`;
  const title = item.title || t('page.untitled');
  const lockLabel = pageLockLabels(item, t);
  const drop = useDropHandlers(
    item.id,
    (pos) =>
      pos === 'inside'
        ? { to: { parentId: item.id } }
        : { to: locOf(item), ...(pos === 'before' ? { beforeId: item.id } : { afterId: item.id }) },
    true,
  );
  const fail = (err: unknown) => toast.show({ message: errorText(err), tone: 'danger' });
  // BLK-06 블록 끌기(편집기)가 먼저, 아니면 페이지 끌기(트리 이동)
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!blockDragOver(qc, item.id, e)) drop.onDragOver(e);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (useBlockDrag.getState().active) {
      e.preventDefault();
      void blockDrop(qc, { id: item.id, title: item.title }, (message, tone) =>
        toast.show({ message, ...(tone ? { tone } : {}) }),
      );
    } else drop.onDrop(e);
  };
  const menuOpen = useTreeMenu((s) => s.openKey === item.id);
  const createChild = () =>
    void newPage(qc, { parentId: item.id })
      .then((id) => nav(`/p/${id}`))
      .catch(fail);
  const menu: MenuEntry[] = [
    { key: 'child', label: t('tree.newChild'), onSelect: createChild },
    // DB-01 새 데이터베이스 · DB-08 CSV로 데이터베이스 만들기
    {
      key: 'child-db',
      label: t('db.newDatabase'),
      onSelect: () =>
        void newDatabase(qc, { parentId: item.id })
          .then((id) => nav(`/p/${id}`))
          .catch(fail),
    },
    {
      key: 'child-csv',
      label: t('db.csvImportNewMenu'),
      onSelect: () => openCsvImport({ parentId: item.id }),
    },
    {
      key: 'fav',
      label: isFav ? t('tree.removeFavorite') : t('tree.addFavorite'),
      onSelect: () =>
        void toggleFavorite(qc, {
          id: item.id,
          title: item.title,
          icon: item.icon,
          kind: item.kind,
          teamspaceId: item.teamspaceId,
        }).catch(fail),
    },
    {
      key: 'link',
      label: t('tree.copyLink'),
      onSelect: () =>
        void navigator.clipboard
          ?.writeText(appUrl(href))
          .then(() => toast.show({ message: t('tree.linkCopied') })),
    },
    {
      key: 'dup',
      label: t('tree.duplicate'),
      onSelect: () =>
        void duplicate(qc, item.id)
          .then((r) =>
            toast.show({
              message: r.mode === 'sync' ? t('tree.duplicated') : t('tree.duplicating'),
            }),
          )
          .catch(fail),
    },
    // IO 가져오기(이 페이지 아래로) · 내보내기
    ...(item.kind === 'page'
      ? [
          {
            key: 'import',
            label: t('io.import.menuChild'),
            onSelect: () =>
              useIoDialogs
                .getState()
                .openImport({ kind: 'page', pageId: item.id, title: item.title, mode: 'child' }),
          },
          {
            key: 'export',
            label: t('io.export.menu'),
            onSelect: () => useIoDialogs.getState().openExport(item.id, item.title),
          },
        ]
      : []),
    'separator',
    {
      key: 'trash',
      label: t('tree.trash'),
      tone: 'danger',
      onSelect: () =>
        void trash(qc, item.id)
          .then((r) => {
            toast.show({ message: t('tree.trashed', { count: r.count }) });
            if (current) nav('/');
          })
          .catch(fail),
    },
  ];
  return (
    <li
      role="treeitem"
      aria-level={level}
      aria-expanded={item.hasChildren ? expanded : undefined}
      aria-selected={current}
      aria-label={treeItemName(title, lockLabel)}
      tabIndex={current ? 0 : -1}
      data-key={item.id}
      data-href={href}
      className="outline-none"
    >
      <TreeRow
        level={level}
        label={title}
        icon={
          <PageIcon
            icon={item.icon}
            kind={item.kind}
            className={current ? 'text-on-brand' : undefined}
          />
        }
        expandable={item.hasChildren}
        expanded={expanded}
        onToggle={() => setExpanded(item.id, !expanded)}
        onActivate={() => nav(href)}
        current={current}
        locked={!item.inherit || item.locked}
        {...(lockLabel ? { lockLabel } : {})}
        dragId={item.id}
        dropKey={item.id}
        allowSiblings
        expandLabel={t('tree.expand')}
        collapseLabel={t('tree.collapse')}
        onDragStart={(e) => {
          e.dataTransfer.setData(PAGE_MIME, item.id);
          e.dataTransfer.setData('text/uri-list', appUrl(href));
          e.dataTransfer.effectAllowed = 'move';
          useTreeDnd.setState({ source: { pageId: item.id, title: item.title }, target: null });
        }}
        onDragOver={onDragOver}
        onDrop={onDrop}
        actions={
          <>
            <Menu
              label={t('tree.pageMenu')}
              items={menu}
              open={menuOpen}
              onOpenChange={(o) => useTreeMenu.setState({ openKey: o ? item.id : null })}
              trigger={
                <IconButton
                  tone="sidebar"
                  size={20}
                  tabIndex={-1}
                  label={`${t('tree.pageMenu')}: ${title}`}
                  icon={<MoreHorizontal size={14} />}
                />
              }
            />
            <IconButton
              tone="sidebar"
              size={20}
              tabIndex={-1}
              label={`${t('tree.newChild')}: ${title}`}
              icon={<Plus size={14} />}
              onClick={() =>
                void newPage(qc, { parentId: item.id })
                  .then((id) => nav(`/p/${id}`))
                  .catch(fail)
              }
            />
          </>
        }
      />
      {item.hasChildren && (
        <PageNodes scope={scope} parentId={item.id} level={level + 1} hidden={!expanded} />
      )}
    </li>
  );
}
