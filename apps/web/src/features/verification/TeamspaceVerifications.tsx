import { Select, Skeleton, cn } from '@libro/ui';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useVerifications, type VerificationFilter } from '../../api/verification';
import { errorText, t } from '../../i18n';
import { VerificationBadge } from './Verification';
import { PageIconGlyph } from '../pages/PageIconGlyph';

/** VRF-03 팀스페이스 설정 > 검증 현황: 개수 · 목록 · 상태 필터 · 정렬 */
export function TeamspaceVerifications({
  teamspaceId,
  onNavigate,
}: {
  teamspaceId: string;
  onNavigate?: () => void;
}) {
  const [status, setStatus] = useState<VerificationFilter>('');
  const [sort, setSort] = useState<'expires' | 'updated' | 'title'>('expires');
  const q = useVerifications(teamspaceId, status, sort);
  const counts = q.data?.counts;
  const cells: { key: VerificationFilter; label: string; n: number | undefined }[] = [
    { key: 'verified', label: t('verify.count.verified'), n: counts?.verified },
    { key: 'expiring', label: t('verify.count.expiring'), n: counts?.expiring },
    { key: 'expired', label: t('verify.count.expired'), n: counts?.expired },
    { key: 'unverified', label: t('verify.count.unverified'), n: counts?.unverified },
  ];
  return (
    <div className="flex flex-col gap-4">
      <ul
        aria-label={t('verify.summary')}
        className="m-0 grid list-none grid-cols-4 gap-2 p-0 max-sm:grid-cols-2"
      >
        {cells.map((c) => (
          <li key={c.key}>
            <button
              type="button"
              aria-pressed={status === c.key}
              onClick={() => setStatus(status === c.key ? '' : c.key)}
              className={cn(
                'flex w-full flex-col items-start rounded-lg border border-line p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus',
                status === c.key && 'menu-selected',
              )}
            >
              <span className="text-ui-title-lg font-bold text-primary">{c.n ?? '–'}</span>
              <span className="text-ui-caption text-secondary">{c.label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-3">
        <Select
          label={t('verify.filter')}
          value={status}
          onChange={(e) => setStatus(e.target.value as VerificationFilter)}
          options={[
            { value: '', label: t('search.all') },
            ...cells.map((c) => ({ value: c.key, label: c.label })),
          ]}
          className="w-36"
        />
        <Select
          label={t('verify.sort')}
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
          options={[
            { value: 'expires', label: t('verify.sort.expires') },
            { value: 'updated', label: t('verify.sort.updated') },
            { value: 'title', label: t('verify.sort.title') },
          ]}
          className="w-36"
        />
      </div>
      {q.isPending ? (
        <Skeleton height={120} />
      ) : q.isError ? (
        <p role="alert" className="text-ui-body text-danger">
          {errorText(q.error)}
        </p>
      ) : !q.data.items.length ? (
        <p className="text-ui-body text-tertiary">{t('verify.none')}</p>
      ) : (
        <ul
          aria-label={t('verify.list')}
          className="m-0 flex list-none flex-col divide-y divide-line p-0"
        >
          {q.data.items.map((it) => (
            <li key={it.page.id} className="flex min-h-11 items-center gap-2 py-1.5">
              <span
                aria-hidden
                className="inline-flex size-5 shrink-0 items-center justify-center text-tertiary"
              >
                <PageIconGlyph icon={it.page.icon} size={16} fallback={<FileText size={14} />} />
              </span>
              <Link
                to={`/p/${it.page.id}`}
                onClick={onNavigate}
                className="min-w-0 flex-1 truncate text-ui-body text-primary hover:underline focus-visible:outline-2 focus-visible:outline-focus"
              >
                {it.page.title || t('page.untitled')}
              </Link>
              {it.verification ? (
                <VerificationBadge v={it.verification} />
              ) : (
                <span className="text-ui-caption text-tertiary">
                  {t('verify.count.unverified')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
