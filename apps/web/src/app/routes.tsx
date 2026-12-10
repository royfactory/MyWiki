import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { LoginPage } from '../features/auth/LoginPage';
import { NotFoundPage } from '../features/errors/NotFoundPage';
import { HomePage } from '../features/home/HomePage';
import { InboxPage } from '../features/notifications/InboxPage';
import { PlaceholderPage } from '../features/placeholder/PlaceholderPage';
import { SearchPage } from '../features/search/SearchPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { TrashPage } from '../features/trash/TrashPage';
import { TeamspacePage } from '../features/teamspaces/TeamspacePage';
import { loadedPageView, loadPageView } from '../lib/firstScreen';
import { AuthGate, GuestOnly } from './AuthGate';
import { AppShell } from './shell/AppShell';

// 편집기(Tiptap·Yjs)는 페이지를 열 때 따로 불러온다 — 셸·로그인 화면이 먼저 뜬다
const TemplatesPage = lazy(() =>
  import('../features/templates/TemplatesPage').then((m) => ({ default: m.TemplatesPage })),
);
const TrashPageRoute = lazy(() =>
  import('../features/trash/TrashPageView').then((m) => ({ default: m.TrashPageRoute })),
);
const AdminPage = lazy(() =>
  import('../features/admin/AdminPage').then((m) => ({ default: m.AdminPage })),
);
const JobsPage = lazy(() =>
  import('../features/io/JobsPage').then((m) => ({ default: m.JobsPage })),
);
const LazyPageView = lazy(() => loadPageView().then((m) => ({ default: m.PageView })));
/** 청크를 이미 받았으면 Suspense 없이 바로 (fallback 뒤 300ms 늦게 보이는 것 방지, NFR-01) */
function PageView() {
  const m = loadedPageView();
  return m ? <m.PageView /> : <LazyPageView />;
}

/** 앱 경로 (base는 라우터 basename이 붙인다). 페이지 URL은 /p/<pageId> (04 §5.1) */
export const routes: RouteObject[] = [
  {
    path: '/login',
    element: (
      <GuestOnly>
        <LoginPage />
      </GuestOnly>
    ),
  },
  {
    path: '/',
    element: (
      <AuthGate>
        <AppShell />
      </AuthGate>
    ),
    children: [
      { index: true, element: <HomePage /> },
      { path: 'search', element: <SearchPage /> },
      { path: 'inbox', element: <InboxPage /> },
      { path: 'private', element: <PlaceholderPage titleKey="placeholder.private" /> },
      {
        path: 'templates',
        element: (
          <Suspense fallback={null}>
            <TemplatesPage />
          </Suspense>
        ),
      },
      { path: 'trash', element: <TrashPage /> },
      {
        path: 'trash/:pageId',
        element: (
          <Suspense fallback={null}>
            <TrashPageRoute />
          </Suspense>
        ),
      },
      { path: 't/:teamspaceId', element: <TeamspacePage /> },
      {
        path: 'p/:pageId',
        element: (
          <Suspense fallback={null}>
            <PageView />
          </Suspense>
        ),
      },
      { path: 'settings', element: <SettingsPage /> },
      {
        path: 'jobs',
        element: (
          <Suspense fallback={null}>
            <JobsPage />
          </Suspense>
        ),
      },
      {
        path: 'settings/admin/:tab?',
        element: (
          <Suspense fallback={null}>
            <AdminPage />
          </Suspense>
        ),
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
