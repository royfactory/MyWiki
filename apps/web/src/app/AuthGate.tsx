import { Spinner } from '@libro/ui';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { t } from '../i18n';
import { useSession } from '../stores/session';

/** 로그인해야 보이는 화면. 첫 refresh 중에는 빈 화면 대신 불러오는 중 표시 */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useSession((s) => s.status);
  const loc = useLocation();
  if (status === 'loading') return <FullscreenLoading />;
  if (status === 'anon')
    return (
      <Navigate to="/login" replace state={{ from: `${loc.pathname}${loc.search}${loc.hash}` }} />
    );
  return <>{children}</>;
}

/** 로그인 화면: 이미 로그인했으면 홈으로 */
export function GuestOnly({ children }: { children: ReactNode }) {
  const status = useSession((s) => s.status);
  if (status === 'loading') return <FullscreenLoading />;
  if (status === 'authed') return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function FullscreenLoading() {
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center gap-2 text-ui-body text-tertiary"
    >
      <Spinner size={16} />
      {t('app.loading')}
    </div>
  );
}
