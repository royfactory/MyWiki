import type { BootstrapResponse, BootstrapTeamspace, FavoriteItem } from '@libro/shared';
import { useIoDialogs } from '../io/common';
import { IconButton, Menu, Skeleton, useToast, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { generateKeyBetween } from 'fractional-indexing';
import { Compass, Lock, MoreHorizontal, Plus, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { qk } from '../../api/keys';
import { useBootstrap } from '../../api/queries';
import { useSharedWithMe } from '../../api/pages';
import {
  saveSidebarState,
  setFavoritesOptimistic,
  useFavorites,
  useSidebarState,
} from '../../api/personal';
import { errorText, t } from '../../i18n';
import { useCurrentPage, useTreeMenu, useTreeStore } from '../../stores/tree';
import { useTeamspaceDialogs } from '../teamspaces/dialogs-store';
import { newPage } from './actions';
import { newDatabase, openCsvImport } from '../database/actions';
import { useTreeDnd } from './dnd';
import { PageIcon, PageNodes, Tree, useDropHandlers } from './PageTree';
import { pageLockLabels, TreeRow, treeItemName } from './TreeRow';

function SectionTitle({
  id,
  children,
  action,
}: {
  id: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="group/sec mt-4 mb-1 flex h-6 items-center justify-between px-2">
      <h2 id={id} className="text-ui-caption font-semibold text-on-sidebar-muted">
        {children}
      </h2>
      {action && (
        <span className="opacity-0 group-focus-within/sec:opacity-100 group-hover/sec:opacity-100">
          {action}
        </span>
      )}
    </div>
  );
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 팀스페이스 순서: /me/sidebar의 teamspaceOrder가 먼저, 나머지는 sortKey 순 (WS-03) */
export function orderTeamspaces(list: BootstrapTeamspace[], order: string[], hidden: string[]) {
  const pos = new Map(order.map((id, i) => [id, i]));
  const active = list.filter((x) => !x.archived);
  const sorted = [...active].sort((a, b) => {
    const pa = pos.get(a.id);
    const pb = pos.get(b.id);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return cmp(a.sortKey, b.sortKey);
  });
  const hiddenSet = new Set(hidden);
  return {
    visible: sorted.filter((x) => !hiddenSet.has(x.id)),
    hidden: sorted.filter((x) => hiddenSet.has(x.id)),
  };
}

/** PAGE-07 즐겨찾기: 별표한 페이지, 끌어서 정렬 */
export function FavoritesSection() {
  const boot = useBootstrap();
  const favs = useFavorites();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const currentId = useCurrentPage((s) => s.pageId);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; pos: 'before' | 'after' } | null>(null);
  // 서버 목록이 아직 없으면 bootstrap 값으로 먼저 보여준다
  const items: FavoriteItem[] =
    favs.data ??
    boot.data?.favorites.map((f) => ({ ...f, kind: 'page' as const, teamspaceId: null })) ??
    [];
  const reorder = (id: string, target: string, pos: 'before' | 'after') => {
    if (id === target) return;
    const rest = items.filter((f) => f.pageId !== id);
    const i = rest.findIndex((f) => f.pageId === target) + (pos === 'after' ? 1 : 0);
    const moved = items.find((f) => f.pageId === id)!;
    const sortKey = generateKeyBetween(rest[i - 1]?.sortKey ?? null, rest[i]?.sortKey ?? null);
    const next = [...rest.slice(0, i), { ...moved, sortKey }, ...rest.slice(i)];
    setFavoritesOptimistic(qc, next).catch((e: unknown) =>
      toast.show({ message: errorText(e), tone: 'danger' }),
    );
  };
  return (
    <section aria-labelledby="sb-fav">
      <SectionTitle id="sb-fav">{t('shell.favorites')}</SectionTitle>
      {boot.isPending && !favs.data ? (
        <SidebarSkeleton />
      ) : items.length ? (
        <Tree label={t('shell.favorites')}>
          {items.map((f) => (
            <li
              key={f.pageId}
              role="treeitem"
              aria-level={1}
              aria-selected={currentId === f.pageId}
              aria-label={f.title || t('page.untitled')}
              tabIndex={-1}
              data-href={`/p/${f.pageId}`}
              className="outline-none"
            >
              <div
                draggable
                onDragStart={(e) => {
                  setDrag(f.pageId);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', f.title);
                }}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  setOver({
                    id: f.pageId,
                    pos: e.clientY < r.top + r.height / 2 ? 'before' : 'after',
                  });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag && over) reorder(drag, over.id, over.pos);
                  setDrag(null);
                  setOver(null);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setOver(null);
                }}
                className="relative"
              >
                {over?.id === f.pageId && (
                  <span
                    aria-hidden
                    className={`pointer-events-none absolute right-1 left-2 z-10 h-0.5 rounded-full bg-drop-indicator ${over.pos === 'before' ? '-top-px' : '-bottom-px'}`}
                  />
                )}
                <TreeRow
                  level={1}
                  label={f.title || t('page.untitled')}
                  icon={
                    <PageIcon
                      icon={f.icon}
                      className={currentId === f.pageId ? 'text-on-brand' : undefined}
                    />
                  }
                  expandable={false}
                  expanded={false}
                  onToggle={() => {}}
                  onActivate={() => nav(`/p/${f.pageId}`)}
                  current={currentId === f.pageId}
                  dropKey={`fav:${f.pageId}`}
                  allowSiblings={false}
                  expandLabel={t('tree.expand')}
                  collapseLabel={t('tree.collapse')}
                />
              </div>
            </li>
          ))}
        </Tree>
      ) : (
        <p className="px-2 text-ui-caption leading-[30px] text-on-sidebar-muted">
          {t('shell.favoritesEmpty')}
        </p>
      )}
    </section>
  );
}

/** WS-02·03 팀스페이스 섹션: 루트 행(팀스페이스) 아래 페이지 트리. 순서·숨김은 /me/sidebar */
export function TeamspacesSection() {
  const boot = useBootstrap();
  const side = useSidebarState();
  const qc = useQueryClient();
  const toast = useToast();
  const dialogs = useTeamspaceDialogs();
  const [showHidden, setShowHidden] = useState(false);
  const showHiddenRef = useRef<HTMLButtonElement>(null);
  const order = side.data?.teamspaceOrder ?? [];
  // QA B3: bootstrap이 숨긴 팀스페이스도 hidden:true로 준다 → 사이드바 설정을 받기 전에도 "숨긴 팀스페이스 N개"로 되돌릴 수 있다
  const hiddenIds =
    side.data?.hiddenTeamspaces ??
    (boot.data?.teamspaces ?? []).filter((x) => x.hidden).map((x) => x.id);
  const { visible, hidden } = orderTeamspaces(boot.data?.teamspaces ?? [], order, hiddenIds);
  const all = [...visible, ...hidden];
  const save = (next: { teamspaceOrder: string[]; hiddenTeamspaces: string[] }) =>
    saveSidebarState(qc, next).catch((e: unknown) =>
      toast.show({ message: errorText(e), tone: 'danger' }),
    );
  const move = (id: string, dir: -1 | 1) => {
    const ids = visible.map((x) => x.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void save({
      teamspaceOrder: [...ids, ...hidden.map((x) => x.id)],
      hiddenTeamspaces: hiddenIds,
    });
  };
  const toggleHidden = (id: string, hide: boolean) => {
    qc.setQueryData<BootstrapResponse>(qk.bootstrap, (d) =>
      d
        ? { ...d, teamspaces: d.teamspaces.map((x) => (x.id === id ? { ...x, hidden: hide } : x)) }
        : d,
    );
    void save({
      teamspaceOrder: all.map((x) => x.id),
      hiddenTeamspaces: hide ? [...new Set([...hiddenIds, id])] : hiddenIds.filter((x) => x !== id),
    });
    // M3 검토 H5: 숨기면 그 행이 사라진다 → "숨긴 팀스페이스 보기"로 포커스 (메뉴가 닫힌 뒤)
    if (hide && !showHidden) setTimeout(() => showHiddenRef.current?.focus(), 50);
  };
  const canCreate =
    boot.data &&
    (boot.data.me.role !== 'member' || boot.data.workspace.settings.teamspaceCreation === 'all');

  return (
    <section aria-labelledby="sb-ts">
      <SectionTitle
        id="sb-ts"
        action={
          <span className="flex gap-0.5">
            <IconButton
              tone="sidebar"
              size={20}
              label={t('teamspace.browse')}
              icon={<Compass size={14} />}
              onClick={() => dialogs.open({ kind: 'browse' })}
            />
            {canCreate && (
              <IconButton
                tone="sidebar"
                size={20}
                label={t('teamspace.create')}
                icon={<Plus size={14} />}
                onClick={() => dialogs.open({ kind: 'create' })}
              />
            )}
          </span>
        }
      >
        {t('shell.teamspaces')}
      </SectionTitle>
      {boot.isPending ? (
        <SidebarSkeleton />
      ) : visible.length || hidden.length ? (
        <Tree label={t('shell.teamspaces')}>
          {(showHidden ? [...visible, ...hidden] : visible).map((ts, i) => (
            <TeamspaceRoot
              key={ts.id}
              ts={ts}
              isHidden={hiddenIds.includes(ts.id)}
              first={i === 0}
              last={i === visible.length - 1}
              onMove={(dir) => move(ts.id, dir)}
              onHide={(h) => toggleHidden(ts.id, h)}
            />
          ))}
        </Tree>
      ) : (
        <p className="px-2 text-ui-caption leading-[30px] text-on-sidebar-muted">
          {t('shell.teamspacesEmpty')}
        </p>
      )}
      {hidden.length > 0 && (
        <button
          ref={showHiddenRef}
          type="button"
          onClick={() => setShowHidden((s) => !s)}
          className="mt-1 h-[26px] rounded-sm px-2 text-ui-caption text-on-sidebar-muted hover:bg-sidebar-hover hover:text-on-sidebar focus-visible:outline-2 focus-visible:outline-focus-sidebar"
          aria-expanded={showHidden}
        >
          {showHidden
            ? t('teamspace.hideHidden')
            : t('teamspace.showHidden', { count: hidden.length })}
        </button>
      )}
    </section>
  );
}

function TeamspaceRoot({
  ts,
  isHidden,
  first,
  last,
  onMove,
  onHide,
}: {
  ts: BootstrapTeamspace;
  isHidden: boolean;
  first: boolean;
  last: boolean;
  onMove: (dir: -1 | 1) => void;
  onHide: (hide: boolean) => void;
}) {
  const key = `ts:${ts.id}`;
  const expanded = useTreeStore((s) => !!s.expanded[key]);
  const setExpanded = useTreeStore((s) => s.setExpanded);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const dialogs = useTeamspaceDialogs();
  const isMember = ts.myRole !== null;
  const drop = useDropHandlers(key, () => ({ to: { teamspaceId: ts.id } }), false);
  const menuOpen = useTreeMenu((s) => s.openKey === key);
  const createRoot = () =>
    void newPage(qc, { teamspaceId: ts.id })
      .then((id) => nav(`/p/${id}`))
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }));
  const menu: MenuEntry[] = [
    ...(isMember ? [{ key: 'new', label: t('tree.newPage'), onSelect: createRoot }] : []),
    ...(isMember && !ts.archived
      ? [
          {
            key: 'new-db',
            label: t('db.newDatabase'),
            onSelect: () =>
              void newDatabase(qc, { teamspaceId: ts.id })
                .then((id) => nav(`/p/${id}`))
                .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' })),
          },
          {
            key: 'new-csv',
            label: t('db.csvImportNewMenu'),
            onSelect: () => openCsvImport({ teamspaceId: ts.id }),
          },
        ]
      : []),
    ...(isMember && !ts.archived
      ? [
          {
            key: 'import',
            label: t('io.import.menu'),
            onSelect: () =>
              useIoDialogs
                .getState()
                .openImport({ kind: 'teamspace', teamspaceId: ts.id, name: ts.name }),
          },
        ]
      : []),
    {
      key: 'settings',
      label: t('teamspace.settings'),
      onSelect: () => dialogs.open({ kind: 'settings', teamspaceId: ts.id, tab: 'general' }),
    },
    {
      key: 'members',
      label: t('teamspace.members'),
      onSelect: () => dialogs.open({ kind: 'settings', teamspaceId: ts.id, tab: 'members' }),
    },
    'separator',
    ...(!first && !isHidden
      ? [{ key: 'up', label: t('teamspace.moveUp'), onSelect: () => onMove(-1) }]
      : []),
    ...(!last && !isHidden
      ? [{ key: 'down', label: t('teamspace.moveDown'), onSelect: () => onMove(1) }]
      : []),
    {
      key: 'hide',
      label: isHidden ? t('teamspace.unhide') : t('teamspace.hide'),
      onSelect: () => onHide(!isHidden),
    },
    ...(isMember
      ? ([
          'separator',
          {
            key: 'leave',
            label: t('teamspace.leave'),
            tone: 'danger' as const,
            onSelect: () => dialogs.open({ kind: 'leave', teamspaceId: ts.id }),
          },
        ] as MenuEntry[])
      : []),
  ];
  return (
    <li
      role="treeitem"
      aria-level={1}
      aria-expanded={expanded}
      aria-label={isHidden ? `${ts.name} (${t('teamspace.hiddenMark')})` : ts.name}
      tabIndex={-1}
      data-key={key}
      data-href={`/t/${ts.id}`}
      className="outline-none"
    >
      <TreeRow
        level={1}
        label={ts.name}
        icon={
          ts.icon ? (
            <span className="text-[15px] leading-none">{ts.icon}</span>
          ) : (
            <Users size={16} strokeWidth={1.75} />
          )
        }
        expandable
        expanded={expanded}
        onToggle={() => setExpanded(key, !expanded)}
        onActivate={() => setExpanded(key, !expanded)}
        locked={ts.visibility === 'closed'}
        {...(isHidden ? { hiddenMark: t('teamspace.hiddenMark') } : {})}
        dropKey={key}
        allowSiblings={false}
        expandLabel={t('tree.expand')}
        collapseLabel={t('tree.collapse')}
        {...drop}
        actions={
          <>
            <Menu
              label={t('teamspace.menu')}
              items={menu}
              open={menuOpen}
              onOpenChange={(o) => useTreeMenu.setState({ openKey: o ? key : null })}
              trigger={
                <IconButton
                  tone="sidebar"
                  size={20}
                  tabIndex={-1}
                  label={`${t('teamspace.menu')}: ${ts.name}`}
                  icon={<MoreHorizontal size={14} />}
                />
              }
            />
            {isMember && (
              <IconButton
                tone="sidebar"
                size={20}
                tabIndex={-1}
                label={`${t('tree.newPage')}: ${ts.name}`}
                icon={<Plus size={14} />}
                onClick={() =>
                  void newPage(qc, { teamspaceId: ts.id })
                    .then((id) => nav(`/p/${id}`))
                    .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
                }
              />
            )}
          </>
        }
      />
      <PageNodes scope={{ teamspaceId: ts.id }} parentId={null} level={2} hidden={!expanded} />
    </li>
  );
}

/** 개인 공간 (나만 보는 페이지, 공유 가능) */
export function PrivateSection() {
  const key = 'private';
  const expanded = useTreeStore((s) => !!s.expanded[key]);
  const setExpanded = useTreeStore((s) => s.setExpanded);
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const drop = useDropHandlers(key, () => ({ to: { private: true } }), false);
  const menuOpen = useTreeMenu((s) => s.openKey === key);
  const create = () =>
    void newPage(qc, { private: true })
      .then((id) => nav(`/p/${id}`))
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }));
  return (
    <section aria-labelledby="sb-private" className="mt-4">
      <h2 id="sb-private" className="sr-only">
        {t('shell.private')}
      </h2>
      <Tree label={t('shell.private')}>
        <li
          role="treeitem"
          aria-level={1}
          aria-expanded={expanded}
          aria-label={t('shell.private')}
          tabIndex={-1}
          data-key={key}
          className="outline-none"
        >
          <TreeRow
            level={1}
            label={t('shell.private')}
            icon={<Lock size={16} strokeWidth={1.75} />}
            expandable
            expanded={expanded}
            onToggle={() => setExpanded(key, !expanded)}
            onActivate={() => setExpanded(key, !expanded)}
            dropKey={key}
            allowSiblings={false}
            expandLabel={t('tree.expand')}
            collapseLabel={t('tree.collapse')}
            {...drop}
            actions={
              <>
                <Menu
                  label={t('shell.private')}
                  open={menuOpen}
                  onOpenChange={(o) => useTreeMenu.setState({ openKey: o ? key : null })}
                  items={[
                    { key: 'new', label: t('tree.newPage'), onSelect: create },
                    {
                      key: 'new-db',
                      label: t('db.newDatabase'),
                      onSelect: () =>
                        void newDatabase(qc, { private: true })
                          .then((id) => nav(`/p/${id}`))
                          .catch((e: unknown) =>
                            toast.show({ message: errorText(e), tone: 'danger' }),
                          ),
                    },
                    {
                      key: 'new-csv',
                      label: t('db.csvImportNewMenu'),
                      onSelect: () => openCsvImport({ private: true }),
                    },
                    {
                      key: 'import',
                      label: t('io.import.menu'),
                      onSelect: () => useIoDialogs.getState().openImport({ kind: 'private' }),
                    },
                  ]}
                  trigger={
                    <IconButton
                      tone="sidebar"
                      size={20}
                      tabIndex={-1}
                      label={`${t('tree.pageMenu')}: ${t('shell.private')}`}
                      icon={<MoreHorizontal size={14} />}
                    />
                  }
                />
                <IconButton
                  tone="sidebar"
                  size={20}
                  tabIndex={-1}
                  label={`${t('tree.newPage')}: ${t('shell.private')}`}
                  icon={<Plus size={14} />}
                  onClick={create}
                />
              </>
            }
          />
          <PageNodes scope={{ private: true }} parentId={null} level={2} hidden={!expanded} />
        </li>
      </Tree>
    </section>
  );
}

/** PAGE-03 공유받은 페이지: 볼 수 없는 부모 아래의 볼 수 있는 페이지 */
export function SharedSection() {
  const q = useSharedWithMe();
  const nav = useNavigate();
  const currentId = useCurrentPage((s) => s.pageId);
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section aria-labelledby="sb-shared">
      <SectionTitle id="sb-shared">{t('shell.shared')}</SectionTitle>
      <Tree label={t('shell.shared')}>
        {items.map((it) => {
          const lockLabel = pageLockLabels(it, t);
          return (
            <li
              key={it.id}
              role="treeitem"
              aria-level={1}
              aria-selected={currentId === it.id}
              aria-label={treeItemName(it.title || t('page.untitled'), lockLabel)}
              tabIndex={-1}
              data-key={it.id}
              data-href={`/p/${it.id}`}
              className="outline-none"
            >
              <TreeRow
                level={1}
                label={it.title || t('page.untitled')}
                icon={
                  <PageIcon
                    icon={it.icon}
                    className={currentId === it.id ? 'text-on-brand' : undefined}
                  />
                }
                expandable={false}
                expanded={false}
                onToggle={() => {}}
                onActivate={() => nav(`/p/${it.id}`)}
                current={currentId === it.id}
                locked={!it.inherit || it.locked}
                {...(lockLabel ? { lockLabel } : {})}
                dropKey={`shared:${it.id}`}
                allowSiblings={false}
                expandLabel={t('tree.expand')}
                collapseLabel={t('tree.collapse')}
              />
            </li>
          );
        })}
      </Tree>
    </section>
  );
}

/** 끌기가 트리 밖에서 끝나면 표시를 지운다 */
export function useDragCleanup() {
  useEffect(() => {
    const end = () => useTreeDnd.setState({ source: null, target: null });
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    return () => {
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end);
    };
  }, []);
}

function SidebarSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-2 px-2 py-1 opacity-30">
      <Skeleton width="70%" />
      <Skeleton width="55%" />
    </div>
  );
}
