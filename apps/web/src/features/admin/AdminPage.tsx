import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@libro/ui';
import { ShieldAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useSession } from '../../stores/session';
import { GroupsSettings } from '../settings/GroupsSettings';
import { AuditAdmin } from './AuditAdmin';
import { MembersAdmin } from './MembersAdmin';
import { TeamspacesAdmin } from './TeamspacesAdmin';
import { WorkspaceAdmin } from './WorkspaceAdmin';

// ADM-01~04 설정 > 관리 (관리자·소유자). 탭은 주소(/settings/admin/<탭>)로 기억해 링크·새로 고침에도 유지

export const ADMIN_TABS = ['members', 'teamspaces', 'groups', 'workspace', 'audit'] as const;
type AdminTab = (typeof ADMIN_TABS)[number];
const isTab = (v: string | undefined): v is AdminTab =>
  !!v && (ADMIN_TABS as readonly string[]).includes(v);

export function AdminPage() {
  useDocumentTitle(t('admin.title'));
  const role = useSession((s) => s.me?.role);
  const { tab } = useParams();
  const nav = useNavigate();
  if (role !== 'owner' && role !== 'admin') return <AdminForbidden />;
  if (tab !== undefined && !isTab(tab)) return <Navigate to="/settings/admin" replace />;
  const current: AdminTab = isTab(tab) ? tab : 'members';
  return (
    <div className="mx-auto w-full max-w-280 px-4 py-10 sm:px-6">
      <p className="m-0 text-ui-body-sm text-secondary">
        <Link to="/settings" className="text-link underline underline-offset-2 hover:no-underline">
          {t('settings.title')}
        </Link>
      </p>
      <h1 className="mt-1 text-doc-h1 font-bold text-primary">{t('admin.title')}</h1>
      <Tabs
        value={current}
        onValueChange={(v) => nav(`/settings/admin/${v}`, { replace: true })}
        className="mt-6"
      >
        {/* L7: 360px에서 잘리지 않게 좁으면 줄바꿈 */}
        <TabsList label={t('admin.title')} className="max-sm:flex-wrap">
          {ADMIN_TABS.map((k) => (
            <TabsTrigger key={k} value={k}>
              {t(`admin.tab.${k}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="members">
          <MembersAdmin />
        </TabsContent>
        <TabsContent value="teamspaces">
          <TeamspacesAdmin />
        </TabsContent>
        <TabsContent value="groups">
          <GroupsSettings />
        </TabsContent>
        <TabsContent value="workspace">
          <WorkspaceAdmin />
        </TabsContent>
        <TabsContent value="audit">
          <AuditAdmin />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** 멤버가 주소로 들어오면: 403 안내 (메뉴에는 보이지 않는다) */
function AdminForbidden() {
  const nav = useNavigate();
  // L13: 경고 소리(role=alert) 대신 제목으로 포커스 — 화면 이름으로 읽힌다
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => h1.current?.focus(), []);
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-24 text-center">
      <ShieldAlert size={32} aria-hidden className="text-tertiary" />
      <h1
        ref={h1}
        tabIndex={-1}
        className="m-0 text-ui-title-lg font-semibold text-primary outline-none"
      >
        {t('admin.forbiddenTitle')}
      </h1>
      <p className="m-0 text-ui-body text-secondary">{t('admin.forbiddenDesc')}</p>
      <Button onClick={() => nav('/')}>{t('admin.back')}</Button>
    </div>
  );
}
