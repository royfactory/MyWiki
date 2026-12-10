import type { PageSummary } from '@libro/shared';
import { Skeleton } from '@libro/ui';
import { FileText } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useHome } from '../../api/personal';
import { useBootstrap } from '../../api/queries';
import { errorText, t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { fmtDateTime } from '../../lib/format';
import { pageTitleText } from '../../lib/pageTitle';
import { PageIconGlyph } from '../pages/PageIconGlyph';

const when = (iso: string) => fmtDateTime(iso);

function PageCard({
  page,
  meta,
  hash,
  badge,
}: {
  page: PageSummary;
  meta?: ReactNode;
  hash?: string;
  badge?: ReactNode;
}) {
  return (
    <Link
      to={`/p/${page.id}${hash ?? ''}`}
      className="flex min-h-11 items-center gap-2 rounded-sm border border-line px-3 py-2 text-ui-body text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
    >
      <PageIconGlyph
        icon={page.icon}
        size={18}
        fallback={<FileText aria-hidden size={16} className="shrink-0 text-tertiary" />}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate">{pageTitleText(page)}</span>
          {badge}
        </span>
        {(meta || page.teamspace) && (
          <span className="block truncate text-ui-caption text-tertiary">
            {page.teamspace?.name}
            {page.teamspace && meta ? ' · ' : ''}
            {meta}
          </span>
        )}
      </span>
    </Link>
  );
}

function Section({
  id,
  title,
  empty,
  children,
  count,
}: {
  id: string;
  title: string;
  empty: string;
  children: ReactNode;
  count: number;
}) {
  return (
    <section aria-labelledby={id} className="mt-10">
      <h2 id={id} className="text-ui-body font-semibold text-secondary">
        {title}
      </h2>
      {count ? (
        <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">{children}</ul>
      ) : (
        <p className="mt-3 rounded-lg bg-subtle px-4 py-6 text-ui-body text-tertiary">{empty}</p>
      )}
    </section>
  );
}

/** PAGE-07 홈: 최근 방문, 내가 최근 편집, 나를 멘션 (GET /home) */
export function HomePage() {
  const boot = useBootstrap();
  const home = useHome();
  useDocumentTitle(t('home.title'));
  const d = home.data;
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 py-12">
      <h1 className="text-doc-h1 font-bold text-primary">
        {boot.data ? t('home.greeting', { name: boot.data.me.name }) : t('home.title')}
      </h1>
      {home.isPending ? (
        <div aria-busy="true" className="mt-10 flex flex-col gap-3">
          <Skeleton width="40%" />
          <Skeleton width="70%" height={44} />
        </div>
      ) : home.isError ? (
        <p role="alert" className="mt-10 text-ui-body text-danger">
          {errorText(home.error)}
        </p>
      ) : (
        <>
          <Section
            id="home-recent"
            title={t('home.recent')}
            empty={t('home.recentEmpty')}
            count={d!.recentVisits.length}
          >
            {d!.recentVisits.map((r) => (
              <li key={r.page.id}>
                <PageCard page={r.page} meta={when(r.visitedAt)} />
              </li>
            ))}
          </Section>
          <Section
            id="home-edited"
            title={t('home.edited')}
            empty={t('home.editedEmpty')}
            count={d!.recentlyEdited.length}
          >
            {d!.recentlyEdited.map((r) => (
              <li key={r.page.id}>
                <PageCard page={r.page} meta={when(r.editedAt)} />
              </li>
            ))}
          </Section>
          <Section
            id="home-mentions"
            title={t('home.mentions')}
            empty={t('home.mentionsEmpty')}
            count={d!.mentions.length}
          >
            {d!.mentions.map((m) => (
              <li key={`${m.page.id}-${m.blockId}`}>
                <PageCard
                  page={m.page}
                  hash={`#b-${m.blockId}`}
                  meta={`${m.mentionedBy?.name ?? ''} · ${when(m.mentionedAt)}`}
                />
              </li>
            ))}
          </Section>
          {/* QA B8 · VRF-02 검토 기한이 다가오거나 지난 문서 */}
          {d!.reviewsDue.length > 0 && (
            <Section
              id="home-reviews"
              title={t('home.reviewsDue')}
              empty=""
              count={d!.reviewsDue.length}
            >
              {d!.reviewsDue.map((r) => (
                <li key={r.page.id}>
                  {/* M3 검토 M4: 기한이 지난 것은 글자 배지로 구분 (06 §5.9) */}
                  <PageCard
                    page={r.page}
                    meta={
                      r.status === 'expired'
                        ? t('home.reviewExpiredOn', { date: when(r.expiresAt) })
                        : t('home.reviewBy', { date: when(r.expiresAt) })
                    }
                    badge={
                      <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-status-review-bg px-1.5 text-ui-caption font-semibold text-status-review">
                        {r.status === 'expired' ? t('home.reviewExpired') : t('home.reviewDueSoon')}
                      </span>
                    }
                  />
                </li>
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
