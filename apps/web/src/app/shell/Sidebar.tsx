import { cn, IconButton, Menu, Popover, Tooltip, type MenuEntry } from '@libro/ui';
import {
  ChevronDown,
  ChevronsLeft,
  Home,
  Inbox,
  LayoutTemplate,
  Search,
  ListChecks,
  Settings,
  Shield,
  Trash2,
} from 'lucide-react';
import { useNavigate } from 'react-router';
import {
  FavoritesSection,
  PrivateSection,
  SharedSection,
  TeamspacesSection,
  useDragCleanup,
} from '../../features/tree/SidebarSections';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, NavLink } from 'react-router';
import { logout } from '../../api/client';
import { updateMe } from '../../api/me';
import { useUnreadCount } from '../../api/notifications';
import { useBootstrap } from '../../api/queries';
import { NotificationList } from '../../features/notifications/NotificationList';
import { LANGUAGE, setLanguage, t } from '../../i18n';
import { composing, shortcutLabel } from '../../lib/keys';
import { useTheme } from '../../lib/theme';
import { clampSidebar, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useUi } from '../../stores/ui';
import { BrandSymbol } from '../BrandSymbol';
import { rememberLogo } from '../../api/admin';
import { viaBasePath } from '../../lib/basePath';

const rowBase =
  'group relative flex h-[30px] w-full items-center gap-2 rounded-sm px-2 text-ui-body font-medium text-on-sidebar outline-none focus-visible:outline-solid hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-sidebar';
/** 06 §5.2 현재 페이지: bg.sidebar-active + 왼쪽 흰 막대 3px + 흰 글자 600 */
const rowActive =
  'aria-[current=page]:bg-sidebar-active aria-[current=page]:font-semibold aria-[current=page]:text-on-brand aria-[current=page]:before:absolute aria-[current=page]:before:inset-y-1 aria-[current=page]:before:left-0 aria-[current=page]:before:w-[3px] aria-[current=page]:before:rounded-full aria-[current=page]:before:bg-on-brand-fill';

function NavRow({
  to,
  icon,
  label,
  end,
  trailing,
}: {
  to: string;
  icon: ReactNode;
  label: string;
  end?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <NavLink to={to} end={end} className={cn(rowBase, rowActive)}>
      <span aria-hidden className="inline-flex size-[18px] shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </NavLink>
  );
}

export interface SidebarProps {
  onSearch: () => void;
  /** 좁은 화면 오버레이면 항목을 누른 뒤 닫는다 */
  onNavigate?: () => void;
  wide: boolean;
}

/**
 * 06 §4.1·§5.2 사이드바: 딥 블루 260px(200~420 조절), 섹션 검색·홈·알림함·즐겨찾기·팀스페이스·개인 공간·템플릿·휴지통.
 * 페이지 트리(WAI-ARIA tree, PAGE-03)는 M1에서 팀스페이스·개인 공간 아래에 붙인다.
 */
export function Sidebar({ onSearch, onNavigate, wide }: SidebarProps) {
  const { data } = useBootstrap();
  const nav = useNavigate();
  useDragCleanup();
  const width = useUi((s) => s.sidebarWidth);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const theme = useTheme();
  const unread = useUnreadCount(data?.unreadNotifications).data ?? 0;

  const menu: MenuEntry[] = [
    ...(data ? [{ group: data.workspace.name }] : []),
    // 하나만 고르는 묶음은 라디오 항목 (menuitemradio)
    {
      radio: t('theme.label'),
      value: theme.pref,
      onValueChange: (p) => theme.setPref(p as 'system' | 'light' | 'dark'),
      options: (['system', 'light', 'dark'] as const).map((p) => ({
        value: p,
        label: t(`theme.${p}`),
      })),
    },
    {
      radio: t('language.label'),
      value: LANGUAGE,
      onValueChange: (l) => {
        if (l === LANGUAGE) return;
        const lang = l as 'ko' | 'en';
        setLanguage(lang);
        // UX-02 프로필에도 저장(다른 기기·브라우저가 따라옴). 저장이 실패해도 이 기기는 바꾼다
        void updateMe({ locale: lang })
          .catch(() => {})
          .finally(() => location.reload());
      },
      // 언어 이름은 그 언어로 쓴다(번역하지 않는 고유 표기)
      options: [
        { value: 'ko', label: '한국어' },
        { value: 'en', label: 'English' },
      ],
    },
    'separator',
    {
      key: 'settings',
      label: t('settings.title'),
      icon: <Settings size={16} />,
      onSelect: () => nav('/settings'),
    },
    // IO-06 내 작업 (가져오기·내보내기)
    {
      key: 'jobs',
      label: t('io.jobs.title'),
      icon: <ListChecks size={16} />,
      onSelect: () => nav('/jobs'),
    },
    // ADM 관리: 관리자·소유자에게만
    ...(data && data.me.role !== 'member'
      ? [
          {
            key: 'admin',
            label: t('admin.title'),
            icon: <Shield size={16} />,
            onSelect: () => nav('/settings/admin'),
          },
        ]
      : []),
    { key: 'logout', label: t('auth.logout'), onSelect: () => void logout() },
  ];

  return (
    <nav
      aria-label={t('shell.sidebar')}
      className="relative flex h-full shrink-0 flex-col bg-sidebar text-on-sidebar"
      style={{ width }}
      onClick={(e) => {
        if (onNavigate && (e.target as HTMLElement).closest('a')) onNavigate();
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 px-2">
        <Menu
          label={t('shell.workspaceMenu')}
          width={240}
          items={menu}
          trigger={
            <button
              type="button"
              aria-label={t('shell.workspaceMenu')}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 text-on-brand hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-focus-sidebar"
            >
              <WorkspaceMark logoUrl={data ? (data.workspace.logoUrl ?? null) : undefined} />
              <span className="truncate text-ui-body font-semibold">{t('app.name')}</span>
              <ChevronDown aria-hidden size={14} className="shrink-0 text-on-sidebar-muted" />
            </button>
          }
        />
        <Tooltip content={t('shell.collapseSidebar')} shortcut={shortcutLabel('Ctrl+\\')}>
          <IconButton
            tone="sidebar"
            label={t('shell.collapseSidebar')}
            icon={<ChevronsLeft size={18} strokeWidth={1.75} />}
            onClick={() => toggleSidebar(wide)}
          />
        </Tooltip>
      </div>

      <div className="flex shrink-0 flex-col gap-px px-2 pb-1">
        <button type="button" onClick={onSearch} className={rowBase}>
          <span aria-hidden className="inline-flex size-[18px] items-center justify-center">
            <Search size={16} strokeWidth={1.75} />
          </span>
          <span className="flex-1 text-left">{t('shell.search')}</span>
          <kbd className="font-sans text-ui-caption text-on-sidebar-muted">
            {shortcutLabel('Ctrl+K')}
          </kbd>
        </button>
        <NavRow to="/" end icon={<Home size={16} strokeWidth={1.75} />} label={t('shell.home')} />
        <InboxButton unread={unread} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <FavoritesSection />
        <TeamspacesSection />
        <SharedSection />
        <PrivateSection />
        <div className="mt-4 flex flex-col gap-px">
          <NavRow
            to="/templates"
            icon={<LayoutTemplate size={16} strokeWidth={1.75} />}
            label={t('shell.templates')}
          />
          <NavRow
            to="/trash"
            icon={<Trash2 size={16} strokeWidth={1.75} />}
            label={t('shell.trash')}
          />
        </div>
      </div>

      {wide && <ResizeHandle />}
    </nav>
  );
}

/** 06 §4.1 폭 200~420 드래그 조절(기억). 키보드: ←→(16px, Shift 48px), Home/End, 두 번 눌러 기본값 */
function ResizeHandle() {
  const width = useUi((s) => s.sidebarWidth);
  const setWidth = useUi((s) => s.setSidebarWidth);
  const start = useRef<{ x: number; w: number } | null>(null);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (composing(e)) return;
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'ArrowLeft') setWidth(width - step);
    else if (e.key === 'ArrowRight') setWidth(width + step);
    else if (e.key === 'Home') setWidth(SIDEBAR_MIN);
    else if (e.key === 'End') setWidth(SIDEBAR_MAX);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('shell.resizeSidebar')}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, w: width };
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (start.current) setWidth(clampSidebar(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={() => (start.current = null)}
      onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:bg-line-sidebar focus-visible:after:w-0.5 focus-visible:after:bg-focus-sidebar"
    />
  );
}

/** NOTI-01 알림함: 사이드바 팝오버(폭 400px), 안 읽은 수 배지(99+), 아래 "모두 보기" */
function InboxButton({ unread }: { unread: number }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label={t('shell.inbox')}
      open={open}
      onOpenChange={setOpen}
      side="right"
      align="start"
      className="w-[400px] max-w-[calc(100vw-16px)]"
      trigger={
        <button type="button" className={rowBase} aria-haspopup="dialog">
          <span aria-hidden className="inline-flex size-[18px] items-center justify-center">
            <Inbox size={16} strokeWidth={1.75} />
          </span>
          <span className="flex-1 text-left">{t('shell.inbox')}</span>
          {unread > 0 && (
            <span className="rounded-full bg-badge-count px-1.5 text-ui-caption leading-[18px] font-semibold text-on-brand">
              <span aria-hidden>{unread > 99 ? '99+' : unread}</span>
              <span className="sr-only">{t('shell.unreadCount', { count: unread })}</span>
            </span>
          )}
        </button>
      }
    >
      <NotificationList compact onNavigate={() => setOpen(false)} />
      <div className="border-t border-line p-2">
        <Link
          to="/inbox"
          onClick={() => setOpen(false)}
          className="block rounded-sm px-2 py-1.5 text-center text-ui-body-sm text-link hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          {t('noti.viewAll')}
        </Link>
      </div>
    </Popover>
  );
}

/** ADM-03 워크스페이스 로고가 있으면 심볼 자리(24px)에, 없거나 못 불러오면 기본 심볼. 로그인 화면용으로 주소를 기억한다 */
function WorkspaceMark({ logoUrl }: { logoUrl: string | null | undefined }) {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (logoUrl !== undefined) rememberLogo(logoUrl);
  }, [logoUrl]);
  if (!logoUrl || failed === logoUrl) return <BrandSymbol size={24} className="shrink-0" />;
  return (
    <img
      src={viaBasePath(logoUrl)}
      alt=""
      className="size-6 shrink-0 rounded-xs bg-canvas object-contain"
      onError={() => setFailed(logoUrl)}
    />
  );
}
