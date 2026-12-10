import { DbDialogs } from '../../features/database/DbDialogs';
import { startPreferencesSync } from '../../lib/preferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { newPage } from '../../features/tree/actions';
import { useCurrentPage } from '../../stores/tree';
import { useBootstrap } from '../../api/queries';
import { errorText, t } from '../../i18n';
import { shortcutOf } from '../../lib/keys';
import { saveLastLocation } from '../../lib/lastLocation';
import { useTheme } from '../../lib/theme';
import { useMediaQuery, WIDE_QUERY } from '../../lib/useMediaQuery';
import { useModalFocus } from '../../lib/useModalFocus';
import { useRealtimeConnection } from '../../realtime/useRealtimeConnection';
import { useDesktopIntegration } from '../../lib/platform/useDesktopIntegration';
import { useUi } from '../../stores/ui';
import { ConnectionBanner } from './ConnectionBanner';
import { RightPanel } from './RightPanel';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { BootstrapError } from './BootstrapError';
import { QuickSearch } from '../../features/search/QuickSearch';
import { ShareDialogHost } from '../../features/sharing/ShareDialog';
import { Lightbox } from '../../features/files/Lightbox';
import { LiveAnnouncer } from './LiveAnnouncer';
import { TeamspaceDialogs } from '../../features/teamspaces/TeamspaceDialogs';
import { MoveConfirmDialog } from '../../features/tree/MoveConfirmDialog';
import { IoDialogs } from '../../features/io/IoDialogs';

/**
 * 06 §4.1 앱 셸: 사이드바(고정 ≥1024px / 오버레이 <1024px) · 상단 바 · 본문 · 우측 패널.
 * 전역 단축키(03 §22): Ctrl+\ 사이드바, Ctrl+Shift+L 다크 모드, Ctrl+K·P 빠른 검색 (IME 조합 중에는 무시)
 */
export function AppShell() {
  const wide = useMediaQuery(WIDE_QUERY);
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const overlayOpen = useUi((s) => s.sidebarOverlayOpen);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const setOverlayOpen = useUi((s) => s.setOverlayOpen);
  const toggleTheme = useTheme((s) => s.toggle);
  const [searchOpen, setSearchOpen] = useState(false);
  // 06 §4.1 상단 바 아래 선은 본문을 스크롤했을 때만
  const [scrolled, setScrolled] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const closeOverlay = useCallback(() => setOverlayOpen(false), [setOverlayOpen]);
  const bootstrap = useBootstrap();
  const loc = useLocation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();

  useRealtimeConnection(bootstrap.data?.eventCursor);
  // 사용자 UI 설정(테마·사이드바·행 여는 방식)을 서버와 맞춘다 (기기 사이 공유)
  const meId = bootstrap.data?.me.id;
  useEffect(() => (meId ? startPreferencesSync(meId) : undefined), [meId]);
  useDesktopIntegration(); // DESK-02·03 데스크톱 앱이면 뱃지·알림 클릭·딥링크

  useEffect(() => {
    // 라우터 경로는 이미 base를 뗀 앱 경로다
    saveLastLocation(`${loc.pathname}${loc.search}`);
  }, [loc.pathname, loc.search]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = shortcutOf(e);
      if (!s) return;
      e.preventDefault();
      if (s === 'toggleSidebar') toggleSidebar(wide);
      else if (s === 'toggleTheme') toggleTheme();
      else if (s === 'quickSearch') setSearchOpen(true);
      else if (s === 'newPage') {
        // 지금 팀스페이스(보고 있는 페이지의 팀스페이스) 최상위, 없으면 개인 공간
        const root = useCurrentPage.getState().rootKey;
        const to = root?.startsWith('ts:')
          ? { teamspaceId: root.slice(3) }
          : { private: true as const };
        newPage(qc, to)
          .then((id) => nav(`/p/${id}`))
          .catch((err: unknown) => toast.show({ message: errorText(err), tone: 'danger' }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, toggleSidebar, toggleTheme, qc, nav, toast]);

  const showFixed = wide && !collapsed;
  const showOverlay = !wide && overlayOpen;
  useModalFocus(overlayRef, showOverlay, closeOverlay);

  return (
    <div className="flex h-full overflow-hidden bg-canvas text-primary">
      <a
        href="#main"
        className="sr-only z-50 rounded-sm bg-canvas px-3 py-2 text-ui-body focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('app.skipToContent')}
      </a>
      {showFixed && <Sidebar wide onSearch={() => setSearchOpen(true)} />}
      {showOverlay && (
        <div
          ref={overlayRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('shell.sidebar')}
          className="fixed inset-0 z-40 flex"
        >
          <div className="h-full shadow-modal">
            <Sidebar
              wide={false}
              onSearch={() => {
                setOverlayOpen(false);
                setSearchOpen(true);
              }}
              onNavigate={() => setOverlayOpen(false)}
            />
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('shell.collapseSidebar')}
            className="flex-1 bg-overlay"
            onClick={() => setOverlayOpen(false)}
          />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <ConnectionBanner />
        <TopBar wide={wide} sidebarHidden={!showFixed} scrolled={scrolled} />
        <div className="flex min-h-0 flex-1">
          <main
            id="main"
            tabIndex={-1}
            onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
            className="min-w-0 flex-1 overflow-y-auto outline-none"
          >
            {bootstrap.isError ? (
              <BootstrapError onRetry={() => void bootstrap.refetch()} />
            ) : (
              <Outlet />
            )}
          </main>
          <RightPanel />
        </div>
      </div>
      <QuickSearch open={searchOpen} onOpenChange={setSearchOpen} />
      <ShareDialogHost />
      <TeamspaceDialogs />
      <LiveAnnouncer />
      <MoveConfirmDialog />
      <Lightbox />
      <IoDialogs />
      <DbDialogs />
    </div>
  );
}
