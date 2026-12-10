import { avatarSrc } from '../../lib/basePath';
import { AVATAR_MAX_BYTES, AVATAR_MIME_TYPES, type MeDto } from '@libro/shared';
import {
  Avatar,
  Button,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
} from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Shield } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { setSession } from '../../api/client';
import { saveNotificationSettings, useNotificationSettings } from '../../api/notifications';
import { qk } from '../../api/keys';
import {
  deleteAvatar,
  revokeOtherSessions,
  revokeSession,
  updateMe,
  uploadAvatar,
  useSessions,
} from '../../api/me';
import { errorText, LANGUAGE, LOCALE, setLanguage, t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useSession } from '../../stores/session';

const TIMEZONES = [
  'Asia/Seoul',
  'Asia/Shanghai',
  'Asia/Ho_Chi_Minh',
  'Asia/Jakarta',
  'Asia/Dhaka',
  'America/New_York',
  'America/Los_Angeles',
  'America/Guatemala',
  'Europe/London',
  'UTC',
];

/** AUTH-04 설정 > 프로필 · AUTH-03 설정 > 보안 */
export function SettingsPage() {
  useDocumentTitle(t('settings.title'));
  const role = useSession((s) => s.me?.role);
  const admin = role === 'owner' || role === 'admin';
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 py-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-doc-h1 font-bold text-primary">{t('settings.title')}</h1>
        {/* ADM 관리(멤버·팀스페이스·그룹·워크스페이스·감사 로그)는 관리자·소유자에게만 보인다 */}
        {admin && (
          <Link
            to="/settings/admin"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line-strong px-3 text-ui-body font-semibold text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <Shield size={14} aria-hidden />
            {t('admin.title')}
          </Link>
        )}
      </div>
      <Tabs defaultValue="profile" className="mt-6">
        <TabsList label={t('settings.title')}>
          <TabsTrigger value="profile">{t('settings.profile')}</TabsTrigger>
          <TabsTrigger value="security">{t('settings.security')}</TabsTrigger>
          <TabsTrigger value="notifications">{t('settings.notifications')}</TabsTrigger>
        </TabsList>
        <TabsContent value="profile">
          <Profile />
        </TabsContent>
        <TabsContent value="security">
          <Security />
        </TabsContent>
        <TabsContent value="notifications">
          <NotificationPrefs />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function useApplyMe() {
  const qc = useQueryClient();
  return (me: MeDto) => {
    useSession.setState({ me });
    qc.setQueryData(qk.bootstrap, (b: { me: MeDto } | undefined) => (b ? { ...b, me } : b));
  };
}

function Profile() {
  const me = useSession((s) => s.me);
  const toast = useToast();
  const apply = useApplyMe();
  const [busy, setBusy] = useState(false);
  if (!me) return null;
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = AVATAR_MIME_TYPES.join(',');
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      if (f.size > AVATAR_MAX_BYTES || !(AVATAR_MIME_TYPES as readonly string[]).includes(f.type)) {
        toast.show({ message: t('settings.avatarRule'), tone: 'danger' });
        return;
      }
      setBusy(true);
      uploadAvatar(f)
        .then(apply)
        .catch(fail)
        .finally(() => setBusy(false));
    };
    input.click();
  };
  const row = (label: string, value: string | null) => (
    <div className="flex gap-4 py-2">
      <dt className="w-32 shrink-0 text-ui-body text-secondary">{label}</dt>
      <dd className="m-0 text-ui-body text-primary">{value || '—'}</dd>
    </div>
  );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <Avatar userId={me.id} name={me.name} src={avatarSrc(me.avatarUrl)} size={72} labelled />
        <div className="flex gap-2">
          <Button onClick={pick} loading={busy}>
            {t('settings.changeAvatar')}
          </Button>
          {me.avatarUrl && (
            <Button variant="ghost" onClick={() => void deleteAvatar().then(apply).catch(fail)}>
              {t('settings.removeAvatar')}
            </Button>
          )}
        </div>
      </div>
      <p className="text-ui-caption text-tertiary">{t('settings.avatarRule')}</p>
      <dl className="m-0 divide-y divide-line">
        {row(t('settings.name'), me.name)}
        {row(t('settings.email'), me.email)}
        {row(t('settings.department'), me.department)}
        {row(t('settings.jobTitle'), me.title)}
      </dl>
      <p className="text-ui-caption text-tertiary">{t('settings.directoryHint')}</p>
      <Select
        label={t('language.label')}
        value={me.locale ?? 'auto'}
        options={[
          { value: 'auto', label: t('settings.languageAuto') },
          { value: 'ko', label: '한국어', lang: 'ko' },
          { value: 'en', label: 'English', lang: 'en' },
        ]}
        onChange={(e) => {
          const v = e.target.value as 'auto' | 'ko' | 'en';
          updateMe({ locale: v === 'auto' ? null : v })
            .then((m) => {
              apply(m);
              const lang = v === 'auto' ? (navigator.language.startsWith('en') ? 'en' : 'ko') : v;
              if (lang !== LANGUAGE) {
                setLanguage(lang);
                location.reload();
              }
            })
            .catch(fail);
        }}
        className="max-w-xs"
      />
      <Select
        label={t('settings.timezone')}
        value={me.timezone}
        options={[...new Set([me.timezone, ...TIMEZONES])].map((z) => ({ value: z, label: z }))}
        onChange={(e) => void updateMe({ timezone: e.target.value }).then(apply).catch(fail)}
        className="max-w-xs"
      />
    </div>
  );
}

function Security() {
  const q = useSessions();
  const qc = useQueryClient();
  const toast = useToast();
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const dt = (iso: string) =>
    new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-title font-semibold text-primary">{t('settings.sessions')}</h2>
        <Button
          variant="danger"
          size="sm"
          onClick={() =>
            void revokeOtherSessions()
              .then((r) => {
                toast.show({ message: t('settings.revokedOthers', { count: r.revoked }) });
                void qc.invalidateQueries({ queryKey: qk.sessions });
              })
              .catch(fail)
          }
        >
          {t('settings.revokeOthers')}
        </Button>
      </div>
      {q.isError && <p className="text-ui-body text-danger">{errorText(q.error)}</p>}
      <ul className="flex flex-col divide-y divide-line">
        {(q.data ?? []).map((s) => (
          <li key={s.id} className="flex min-h-12 items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ui-body text-primary">
                {s.device ?? t('settings.unknownDevice')}
                {s.current && (
                  <span className="ml-2 rounded-xs bg-mention px-1.5 py-0.5 text-ui-caption font-semibold text-link">
                    {t('settings.thisDevice')}
                  </span>
                )}
              </p>
              <p className="text-ui-caption text-tertiary">
                {s.ip ?? ''} · {t('settings.lastSeen', { at: dt(s.lastSeenAt) })}
              </p>
            </div>
            <Button
              size="sm"
              variant={s.current ? 'secondary' : 'ghost'}
              onClick={() =>
                void revokeSession(s.id)
                  .then(() => {
                    if (s.current) setSession(null);
                    else void qc.invalidateQueries({ queryKey: qk.sessions });
                  })
                  .catch(fail)
              }
            >
              {t('settings.signOutSession')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** NOTI-03 이메일 알림: 끄기 · 멘션만 · 전체(멘션·답글·접근 요청·검토 기한) */
function NotificationPrefs() {
  const q = useNotificationSettings();
  const qc = useQueryClient();
  const toast = useToast();
  // L7 실패하면 끝없이 "불러오는 중"이 아니라 오류 + 다시 시도
  if (q.isError)
    return (
      <div role="alert" className="flex items-center gap-2 text-ui-body text-danger">
        <span>{t('settings.loadFailed')}</span>
        <Button size="sm" onClick={() => void q.refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  if (!q.data) return <p className="text-ui-body text-tertiary">{t('app.loading')}</p>;
  return (
    <div className="flex flex-col gap-3">
      <Select
        label={t('settings.emailNoti')}
        hint={t('settings.emailNotiHint')}
        value={q.data.email}
        options={[
          { value: 'all', label: t('settings.emailAll') },
          { value: 'mentions', label: t('settings.emailMentions') },
          { value: 'off', label: t('settings.emailOff') },
        ]}
        onChange={(e) =>
          void saveNotificationSettings(e.target.value as 'all' | 'mentions' | 'off')
            .then((v) => {
              qc.setQueryData(qk.notificationSettings, v);
              toast.show({ message: t('teamspace.saved') });
            })
            .catch((err: unknown) => toast.show({ message: errorText(err), tone: 'danger' }))
        }
        className="max-w-sm"
      />
    </div>
  );
}
