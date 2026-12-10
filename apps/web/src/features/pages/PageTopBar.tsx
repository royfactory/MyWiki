import type { BreadcrumbItem, PageDto } from '@libro/shared';
import { Button, IconButton, Menu, Tooltip, useToast, type MenuEntry } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CloudOff,
  History,
  Lock,
  MessageSquare,
  MoreHorizontal,
  RefreshCw,
  Star,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router';
import { useFavorites } from '../../api/personal';
import { errorText, t } from '../../i18n';
import { appUrl } from '../../lib/basePath';
import { useTopBarSlot } from '../../stores/chrome';
import { useUi } from '../../stores/ui';
import { qk } from '../../api/keys';
import { setFollow } from '../../api/mentions';
import { PresenceAvatars } from '../presence/Presence';
import type { Peer } from './useCollab';
import { duplicate, toggleFavorite, trash } from '../tree/actions';
import { usePatchPage } from './PageHeader';
import { desktopAppLink, isDesktop, openPageInNewWindow } from '../../lib/platform/desktop';
import { openShare } from '../sharing/store';
import { useIoDialogs } from '../io/common';
import { MoveToDialog } from '../tree/MoveToDialog';
import { SaveTemplateDialog } from '../templates/SaveTemplateDialog';
import { useUnverify, VerifyDialog } from '../verification/Verification';
import type { saveStatus } from './useCollab';
import { PageIconGlyph } from './PageIconGlyph';

type Visible = Extract<BreadcrumbItem, { hidden: false }>;

/**
 * PAGE-06 이동 경로: 팀스페이스 › 상위 … › 현재. 4단계를 넘으면 가운데를 `…` 메뉴로 접는다.
 * 볼 수 없는 상위는 `…`로만 보이고 제목을 드러내지 않는다(스크린리더에는 "볼 수 없는 상위 페이지")
 */
export function Breadcrumbs({ page }: { page: PageDto }) {
  const nav = useNavigate();
  const root = page.breadcrumb.root;
  const items = page.breadcrumb.items;
  const rootLabel =
    root.type === 'teamspace'
      ? `${root.icon ? `${root.icon} ` : ''}${root.name}`
      : root.type === 'private'
        ? t('shell.private')
        : t('shell.shared');
  const collapse = items.length > 4;
  const middle = collapse ? items.slice(1, -2) : [];
  const shown: (BreadcrumbItem | 'more')[] = collapse
    ? [items[0]!, 'more', ...items.slice(-2)]
    : items;
  const menu: MenuEntry[] = middle.map((it, i) =>
    it.hidden
      ? {
          key: `h${i}`,
          label: `… (${t('page.breadcrumbHiddenSr')})`,
          disabled: true,
          onSelect: () => {},
        }
      : {
          key: it.id,
          label: `${it.icon?.type === 'emoji' ? `${it.icon.value} ` : ''}${it.title || t('page.untitled')}`,
          ...(it.icon?.type === 'file' ? { icon: <PageIconGlyph icon={it.icon} size={16} /> } : {}),
          onSelect: () => nav(`/p/${it.id}`),
        },
  );
  return (
    <nav aria-label={t('shell.breadcrumb')} className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-1 text-ui-body text-secondary">
        <li className="shrink-0 truncate">{rootLabel}</li>
        {shown.map((it, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            <span aria-hidden className="text-tertiary">
              /
            </span>
            {it === 'more' ? (
              <Menu
                label={t('page.breadcrumbMore')}
                items={menu}
                trigger={
                  <button
                    type="button"
                    aria-label={t('page.breadcrumbMore')}
                    className="rounded-xs px-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    …
                  </button>
                }
              />
            ) : it.hidden ? (
              <span>
                <span aria-hidden>…</span>
                <span className="sr-only">{t('page.breadcrumbHiddenSr')}</span>
              </span>
            ) : (
              <Crumb item={it} current={it.id === page.id} />
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Crumb({ item, current }: { item: Visible; current: boolean }) {
  const label = `${item.icon?.type === 'emoji' ? `${item.icon.value} ` : ''}${item.title || t('page.untitled')}`;
  // PAGE-02 업로드 이미지 아이콘은 글자 앞 16px 정사각
  const img = item.icon?.type === 'file' && (
    <PageIconGlyph icon={item.icon} size={16} className="mr-1 align-[-3px]" />
  );
  if (current)
    return (
      <span aria-current="page" className="truncate text-primary">
        {img}
        {label}
      </span>
    );
  return (
    <Link
      to={`/p/${item.id}`}
      className="max-w-[160px] truncate rounded-xs px-0.5 hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
    >
      {img}
      {label}
    </Link>
  );
}

/** 상단 바 (06 §5.4): 이동 경로 · 저장 상태 · 즐겨찾기 · … (공유·댓글·버전은 M2~M3) */
export function PageTopBar({
  page,
  status,
  peers,
}: {
  page: PageDto;
  status: ReturnType<typeof saveStatus>;
  peers: Peer[];
}) {
  const slot = useTopBarSlot((s) => s.el);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const favs = useFavorites();
  const setPanel = useUi((s) => s.setRightPanel);
  const panel = useUi((s) => s.rightPanel);
  const following = page.following ?? false;
  const patch = usePatchPage(page);
  const isFav = !!favs.data?.some((f) => f.pageId === page.id);
  const can = (a: string) => page.allowedActions.includes(a as never);
  const editable = can('page.edit') && page.readOnlyReason !== 'archived';
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const [dialog, setDialog] = useState<'template' | 'verify' | 'move' | null>(null);
  const unverify = useUnverify(page);
  if (!slot) return null;
  const menu: MenuEntry[] = [
    { group: t('page.display') },
    {
      key: 'full',
      label: t('page.fullWidth'),
      checked: page.fullWidth,
      disabled: !editable,
      onSelect: () => void patch({ fullWidth: !page.fullWidth }),
    },
    {
      key: 'small',
      label: t('page.smallText'),
      checked: page.smallText,
      disabled: !editable,
      onSelect: () => void patch({ smallText: !page.smallText }),
    },
    {
      radio: t('page.font'),
      value: page.font,
      onValueChange: (f) => void patch({ font: f as 'default' | 'serif' | 'mono' }),
      options: (['default', 'serif', 'mono'] as const).map((f) => ({
        value: f,
        label: t(`page.font.${f}`),
        disabled: !editable,
      })),
    },
    'separator',
    ...(can('page.lock')
      ? [
          {
            key: 'lock',
            label: page.locked ? t('page.unlock') : t('page.lock'),
            onSelect: () => void patch({ locked: !page.locked }),
          },
        ]
      : []),
    {
      key: 'link',
      label: t('tree.copyLink'),
      onSelect: () =>
        void navigator.clipboard
          ?.writeText(appUrl(`/p/${page.id}`))
          .then(() => toast.show({ message: t('tree.linkCopied') })),
    },
    ...(can('page.move')
      ? [{ key: 'move', label: t('move.menu'), onSelect: () => setDialog('move') }]
      : []),
    {
      key: 'dup',
      label: t('tree.duplicate'),
      onSelect: () =>
        void duplicate(qc, page.id)
          .then((r) =>
            toast.show({
              message: r.mode === 'sync' ? t('tree.duplicated') : t('tree.duplicating'),
            }),
          )
          .catch(fail),
    },
    { key: 'info', label: t('page.info'), onSelect: () => setPanel('info') },
    ...(can('version.read')
      ? [{ key: 'versions', label: t('version.open'), onSelect: () => setPanel('versions') }]
      : []),
    ...(can('template.save')
      ? [{ key: 'tpl', label: t('template.saveTitle'), onSelect: () => setDialog('template') }]
      : []),
    ...(can('page.verify')
      ? page.verification
        ? [
            { key: 'reverify', label: t('verify.reverify'), onSelect: () => setDialog('verify') },
            { key: 'unverify', label: t('verify.unmark'), onSelect: unverify },
          ]
        : [{ key: 'verify', label: t('verify.mark'), onSelect: () => setDialog('verify') }]
      : []),
    // IO-01~05 가져오기(하위로·덧붙이기·바꾸기는 대화상자에서) · 내보내기
    ...(can('page.import') && editable && page.kind !== 'database'
      ? [
          {
            key: 'import',
            label: t('io.import.menu'),
            onSelect: () =>
              useIoDialogs
                .getState()
                .openImport({ kind: 'page', pageId: page.id, title: page.title }),
          },
        ]
      : []),
    ...(can('page.export')
      ? [
          {
            key: 'export',
            label: t('io.export.menu'),
            onSelect: () => useIoDialogs.getState().openExport(page.id, page.title),
          },
        ]
      : []),
    // DESK-03 데스크톱이면 새 창, 브라우저면 데스크톱 앱에서 열기
    isDesktop()
      ? {
          key: 'newwin',
          label: t('page.openNewWindow'),
          onSelect: () => openPageInNewWindow(page.id),
        }
      : {
          key: 'desktop',
          label: t('page.openInDesktop'),
          onSelect: () => {
            window.location.href = desktopAppLink(page.id);
          },
        },
    ...(can('page.follow')
      ? [
          {
            key: 'follow',
            label: t('page.follow'),
            checked: following,
            onSelect: () =>
              void setFollow(page.id, !following)
                .then((f) => {
                  qc.setQueryData<PageDto>(qk.page(page.id), (p) =>
                    p ? { ...p, following: f } : p,
                  );
                  toast.show({ message: f ? t('page.followed') : t('page.unfollowed') });
                })
                .catch(fail),
          },
        ]
      : []),
    ...(can('page.trash')
      ? ([
          'separator',
          {
            key: 'trash',
            label: t('tree.trash'),
            tone: 'danger' as const,
            onSelect: () =>
              void trash(qc, page.id)
                .then((r) => {
                  toast.show({ message: t('tree.trashed', { count: r.count }) });
                  nav('/');
                })
                .catch(fail),
          },
        ] as MenuEntry[])
      : []),
  ];
  return createPortal(
    <>
      <Breadcrumbs page={page} />
      <SaveStatus status={status} />
      <PresenceAvatars peers={peers} />
      <Tooltip content={isFav ? t('tree.removeFavorite') : t('tree.addFavorite')}>
        <IconButton
          label={isFav ? t('tree.removeFavorite') : t('tree.addFavorite')}
          pressed={isFav}
          icon={
            <Star size={18} strokeWidth={1.75} className={isFav ? 'fill-current' : undefined} />
          }
          onClick={() =>
            void toggleFavorite(qc, {
              id: page.id,
              title: page.title,
              icon: page.icon,
              kind: page.kind === 'row' ? 'page' : page.kind,
              teamspaceId: page.teamspaceId,
            }).catch(fail)
          }
        />
      </Tooltip>
      <Button size="sm" variant="ghost" onClick={() => openShare(page.id)}>
        {!page.inherit && <Lock aria-hidden size={14} className="text-status-locked" />}
        {!page.inherit && <span className="sr-only">{t('share.restricted')}</span>}
        {t('share.open')}
      </Button>
      <Tooltip content={t('comment.panel')}>
        <IconButton
          label={t('comment.panel')}
          pressed={panel === 'comments'}
          icon={<MessageSquare size={18} strokeWidth={1.75} />}
          onClick={() => setPanel(panel === 'comments' ? null : 'comments')}
        />
      </Tooltip>
      {/* 06 §5.4 상단 바 ⏱ 버전 기록 (M3 검토 L8) */}
      {can('version.read') && (
        <Tooltip content={t('version.open')}>
          <IconButton
            label={t('version.open')}
            pressed={panel === 'versions'}
            icon={<History size={18} strokeWidth={1.75} />}
            onClick={() => setPanel(panel === 'versions' ? null : 'versions')}
          />
        </Tooltip>
      )}
      <Menu
        label={t('page.menu')}
        align="end"
        items={menu}
        trigger={
          <IconButton
            label={t('page.menu')}
            icon={<MoreHorizontal size={18} strokeWidth={1.75} />}
          />
        }
      />
      {dialog === 'template' && <SaveTemplateDialog page={page} onClose={() => setDialog(null)} />}
      {dialog === 'verify' && <VerifyDialog page={page} onClose={() => setDialog(null)} />}
      {dialog === 'move' && <MoveToDialog page={page} onClose={() => setDialog(null)} />}
    </>,
    slot,
  );
}

/**
 * BLK-09 저장 상태: 글자로 늘 보이고(640px 미만은 아이콘 + 숨은 글자), 스크린리더에는 오프라인·실패로 바뀔 때만 알린다
 * (입력할 때마다 "동기화 중…"을 읽지 않게)
 */
function SaveStatus({ status }: { status: ReturnType<typeof saveStatus> }) {
  const offline = status.key.startsWith('save.offline');
  const text = t(status.key, { count: status.count });
  const [live, setLive] = useState('');
  const wasOffline = useRef(false);
  useEffect(() => {
    if (offline && !wasOffline.current) setLive(text);
    if (!offline && wasOffline.current) setLive(t('save.saved'));
    wasOffline.current = offline;
  }, [offline, text]);
  const Icon = offline ? CloudOff : status.key === 'save.saved' ? Check : RefreshCw;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-ui-caption text-tertiary">
      {offline && <span aria-hidden className="size-1.5 rounded-full bg-status-offline" />}
      <Icon aria-hidden size={14} className="sm:hidden" />
      <span className="max-sm:sr-only">{text}</span>
      <span role="status" aria-live="polite" className="sr-only">
        {live}
      </span>
    </span>
  );
}
