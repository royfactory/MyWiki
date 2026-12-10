import { OIDC_ERROR_CODES, type OidcErrorCode } from '@libro/shared';
import { Button, Input, Skeleton } from '@libro/ui';
import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { rememberedLogo, ssoStartHref, useAuthConfig } from '../../api/admin';
import { login } from '../../api/client';
import { errorText, t } from '../../i18n';
import { readLastLocation } from '../../lib/lastLocation';
import { Wordmark } from '../../app/BrandSymbol';
import { viaBasePath } from '../../lib/basePath';

const isOidcError = (v: string | null): v is OidcErrorCode =>
  !!v && (OIDC_ERROR_CODES as readonly string[]).includes(v);

/**
 * AUTH-01 더미 계정 로그인(GET /auth/config devLogin일 때만) · AUTH-02 SSO 버튼(oidc.enabled).
 * SSO는 서버 startUrl로 이동 → 돌아오면 Refresh 쿠키가 있어 앱 시작 refresh로 로그인된다.
 * 실패하면 서버가 /login?sso_error=<코드>로 돌려보낸다
 */
export function LoginPage() {
  const nav = useNavigate();
  const loc = useLocation();
  const [params] = useSearchParams();
  const config = useAuthConfig();
  const ssoError = params.get('sso_error');
  const [logoFailed, setLogoFailed] = useState(false);
  const [ssoBusy, setSsoBusy] = useState(false);
  // ADM-03 로고: 서버가 /auth/config에 주면 그것(처음 오는 기기도), 없으면 이 기기에 기억한 주소
  const serverLogo = config.data?.workspace?.logoUrl;
  const logo = logoFailed ? null : serverLogo !== undefined ? serverLogo : rememberedLogo();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // AUTH-01 로그인 후 원래 가려던 곳 → 마지막으로 보던 페이지 → 홈
  const nextPath = () => (loc.state as { from?: string } | null)?.from ?? readLastLocation() ?? '/';

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError(t('auth.required'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      nav(nextPath(), { replace: true });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center bg-subtle px-4 py-12">
      <div className="w-full max-w-100">
        <div className="mb-6 flex flex-col items-center gap-3">
          {logo && (
            <img
              src={viaBasePath(logo)}
              alt={t('admin.ws.logoAlt')}
              className="size-12 rounded-md object-contain"
              onError={() => setLogoFailed(true)}
            />
          )}
          <Wordmark label={t('app.name')} />
        </div>
        <section
          aria-labelledby="login-title"
          className="rounded-xl border border-line bg-canvas px-8 py-8 shadow-modal"
        >
          <h1 id="login-title" className="text-ui-title-lg font-semibold text-primary">
            {t('auth.title')}
          </h1>
          <p className="mt-1 text-ui-body text-secondary">{t('auth.subtitle')}</p>
          {ssoError && (
            <p
              role="alert"
              className="mt-4 rounded-sm bg-subtle px-3 py-2 text-ui-body-sm text-danger"
            >
              {isOidcError(ssoError) ? t(`auth.ssoError.${ssoError}`) : t('auth.ssoError.failed')}
            </p>
          )}
          {config.isPending ? (
            <div className="mt-6 flex flex-col gap-3">
              <Skeleton height={32} />
              <Skeleton height={32} />
            </div>
          ) : (
            <>
              {/* 설정을 못 불러오면 비밀번호 폼을 보여 준다(서버가 막으면 그대로 오류) */}
              {(config.data?.devLogin ?? true) && (
                <form className="mt-6 flex flex-col gap-4" onSubmit={onSubmit} noValidate>
                  <Input
                    label={t('auth.email')}
                    type="email"
                    name="email"
                    autoComplete="username"
                    autoFocus
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <Input
                    label={t('auth.password')}
                    type="password"
                    name="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <div className="min-h-5">
                    {error && (
                      <p role="alert" className="text-ui-body text-danger">
                        {error}
                      </p>
                    )}
                  </div>
                  <Button type="submit" variant="primary" block loading={busy}>
                    {t('auth.submit')}
                  </Button>
                </form>
              )}
              {config.data?.devLogin && config.data.oidc.enabled && (
                <div className="my-5 flex items-center gap-3 text-ui-caption text-tertiary">
                  <span className="h-px flex-1 bg-line" />
                  {t('auth.or')}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              {config.data?.oidc.enabled && config.data.oidc.startUrl ? (
                <Button
                  block
                  variant={config.data.devLogin ? 'secondary' : 'primary'}
                  className={config.data.devLogin ? undefined : 'mt-6'}
                  // L12: 바깥 로그인 화면으로 넘어가는 동안 진행 표시(두 번 누르기 막음)
                  loading={ssoBusy}
                  onClick={() => {
                    setSsoBusy(true);
                    location.href = ssoStartHref(config.data.oidc.startUrl!, nextPath());
                  }}
                >
                  {t('auth.sso')}
                </Button>
              ) : (
                config.data &&
                !config.data.devLogin && (
                  <p role="alert" className="mt-6 text-ui-body-sm text-danger">
                    {t('auth.noLoginMethod')}
                  </p>
                )
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
