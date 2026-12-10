import type { SearchFilters, SearchHit } from '@libro/shared';
import { Avatar, Button, Checkbox, Input, Select, Skeleton, Spinner } from '@libro/ui';
import { BadgeCheck, FileText, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useBootstrap } from '../../api/queries';
import { useSearch } from '../../api/search';
import { VerificationBadge } from '../verification/Verification';
import { errorText, t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { SubjectSearch, useDebounced, type PickedSubject } from '../sharing/SubjectSearch';
import { Highlighted, pathText } from './Highlight';
import { fmtDate, zonedDayStartIso } from '../../lib/format';
import { dbPrefix } from '../../lib/pageTitle';
import { PageIconGlyph } from '../pages/PageIconGlyph';

// SRCH-02~04 전체 검색: 필터(팀스페이스·만든 사람·편집한 사람·수정일·종류·제목만·검증된 문서만), 구절 2개 강조, 더 보기

type Updated = '' | 'today' | '7d' | '30d' | 'custom';
/** yyyy-mm-dd(사용자 프로필 시간대) → ISO. to는 그 날 끝(다음 날 0시) */
const dayIso = (d: string, plus = 0) => zonedDayStartIso(d, plus);
const when = (iso: string) => fmtDate(iso);

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q.trim(), 250);
  const teamspaces = useBootstrap().data?.teamspaces ?? [];
  const [ts, setTs] = useState('');
  const [authors, setAuthors] = useState<PickedSubject[]>([]);
  const [editors, setEditors] = useState<PickedSubject[]>([]);
  const [updated, setUpdated] = useState<Updated>('');
  // M3 검토 L8: 수정일 직접 지정(기간)
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [kind, setKind] = useState<'' | 'page' | 'row'>('');
  const [titleOnly, setTitleOnly] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(params.get('verified') === '1');
  useDocumentTitle(dq ? t('search.titleWith', { q: dq }) : t('shell.search'));
  useEffect(() => {
    const next = new URLSearchParams(params);
    if (dq) next.set('q', dq);
    else next.delete('q');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [dq, params, setParams]);

  const filters: SearchFilters = {
    ...(ts ? { teamspaceIds: [ts] } : {}),
    ...(authors.length ? { authorIds: authors.map((a) => a.id) } : {}),
    ...(editors.length ? { editorIds: editors.map((a) => a.id) } : {}),
    ...(updated === 'custom'
      ? from || to
        ? {
            updated: {
              ...(from ? { from: dayIso(from) } : {}),
              ...(to ? { to: dayIso(to, 1) } : {}),
            },
          }
        : {}
      : updated
        ? { updated }
        : {}),
    ...(kind ? { kinds: [kind] } : {}),
    ...(titleOnly ? { titleOnly: true } : {}),
    ...(verifiedOnly ? { verifiedOnly: true } : {}),
  };
  const res = useSearch(dq, filters);
  const hits = res.data?.pages.flatMap((p) => p.items) ?? [];
  const first = res.data?.pages[0];

  return (
    <div className="mx-auto w-full max-w-220 px-6 py-10">
      <h1 className="m-0 text-ui-title-lg font-bold text-primary">{t('shell.search')}</h1>
      <div className="relative mt-4">
        <Search
          aria-hidden
          size={16}
          className="pointer-events-none absolute top-3 left-3 text-tertiary"
        />
        <label htmlFor="search-q" className="sr-only">
          {t('search.label')}
        </label>
        <input
          id="search-q"
          type="search"
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('search.placeholder')}
          className="h-10 w-full rounded-sm border border-line-strong bg-canvas pr-3 pl-9 text-ui-title text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-focus"
        />
      </div>
      <fieldset className="mt-3 flex flex-wrap items-end gap-3 border-0 p-0">
        <legend className="sr-only">{t('search.filters')}</legend>
        <Select
          label={t('search.teamspace')}
          value={ts}
          onChange={(e) => setTs(e.target.value)}
          options={[
            { value: '', label: t('search.all') },
            ...teamspaces.map((x) => ({ value: x.id, label: x.name })),
          ]}
          className="w-40"
        />
        <Select
          label={t('search.updated')}
          value={updated}
          onChange={(e) => setUpdated(e.target.value as Updated)}
          options={[
            { value: '', label: t('search.anytime') },
            { value: 'today', label: t('search.today') },
            { value: '7d', label: t('search.7d') },
            { value: '30d', label: t('search.30d') },
            { value: 'custom', label: t('search.customRange') },
          ]}
          className="w-32"
        />
        {updated === 'custom' && (
          <>
            <Input
              label={t('search.from')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="w-40"
            />
            <Input
              label={t('search.to')}
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="w-40"
            />
          </>
        )}
        <Select
          label={t('search.kind')}
          value={kind}
          onChange={(e) => setKind(e.target.value as '' | 'page' | 'row')}
          options={[
            { value: '', label: t('search.all') },
            { value: 'page', label: t('search.kindPage') },
            { value: 'row', label: t('search.kindRow') },
          ]}
          className="w-32"
        />
        <PeopleFilter label={t('search.author')} value={authors} onChange={setAuthors} />
        <PeopleFilter label={t('search.editor')} value={editors} onChange={setEditors} />
        <div className="flex h-8 items-center gap-4">
          <Checkbox
            checked={titleOnly}
            onCheckedChange={setTitleOnly}
            label={t('search.titleOnly')}
          />
          <Checkbox
            checked={verifiedOnly}
            onCheckedChange={setVerifiedOnly}
            label={t('search.verifiedOnly')}
          />
        </div>
      </fieldset>

      <div aria-live="polite" className="mt-4 text-ui-body-sm text-secondary">
        {dq && first && (
          <>
            {first.totalApprox
              ? t('search.totalApprox', { count: first.total })
              : t('search.total', { count: first.total, more: first.total >= 1000 ? '+' : '' })}
            {first.titleOnlyApplied && (
              <span className="ml-2 text-tertiary">{t('search.titleOnlyApplied')}</span>
            )}
          </>
        )}
      </div>
      {!dq ? (
        <p className="mt-8 text-center text-ui-body text-tertiary">{t('search.start')}</p>
      ) : res.isPending ? (
        <div aria-busy="true" className="mt-3 flex flex-col gap-2">
          <Skeleton height={72} />
          <Skeleton height={72} />
        </div>
      ) : res.isError ? (
        <p role="alert" className="mt-3 text-ui-body text-danger">
          {errorText(res.error)}
        </p>
      ) : !hits.length ? (
        <p className="mt-8 text-center text-ui-body text-tertiary">{t('search.none')}</p>
      ) : (
        <>
          {/* M3 검토 M1: 다시 불러오는 동안 흐리게 하지 않고(대비) aria-busy + 진행 표시 */}
          {res.isPlaceholderData && (
            <p role="status" className="mt-3 flex items-center gap-2 text-ui-caption text-tertiary">
              <Spinner size={12} />
              {t('app.loading')}
            </p>
          )}
          <ul
            aria-label={t('search.results')}
            aria-busy={res.isPlaceholderData || undefined}
            className="mt-3 flex list-none flex-col gap-2 p-0"
          >
            {hits.map((h) => (
              <li key={h.page.id}>
                <HitCard h={h} />
              </li>
            ))}
            {res.hasNextPage && (
              <li>
                <Button
                  block
                  variant="ghost"
                  loading={res.isFetchingNextPage}
                  onClick={() => void res.fetchNextPage()}
                >
                  {t('tree.loadMore')}
                </Button>
              </li>
            )}
          </ul>
        </>
      )}
    </div>
  );
}

function PeopleFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: PickedSubject[];
  onChange: (v: PickedSubject[]) => void;
}) {
  return (
    <div className="flex w-56 flex-col gap-1">
      <span className="text-ui-body-sm font-semibold text-primary">{label}</span>
      {value.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
          {value.map((p) => (
            <li
              key={p.id}
              className="inline-flex items-center gap-1 rounded-xs bg-mention px-1.5 text-ui-body-sm text-primary"
            >
              {p.name}
              <button
                type="button"
                aria-label={t('share.unpick', { name: p.name })}
                onClick={() => onChange(value.filter((x) => x.id !== p.id))}
                className="inline-flex size-6 items-center justify-center rounded-xs text-tertiary hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X aria-hidden size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <SubjectSearch
        label={label}
        placeholder={t('search.personPlaceholder')}
        groups={false}
        exclude={new Set(value.map((v) => v.id))}
        onPick={(p) => onChange([...value, p])}
      />
    </div>
  );
}

function HitCard({ h }: { h: SearchHit }) {
  const title = h.page.title || t('page.untitled');
  return (
    <article className="rounded-lg border border-line p-3 hover:bg-muted">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="inline-flex size-5 shrink-0 items-center justify-center text-tertiary"
        >
          <PageIconGlyph icon={h.page.icon} size={18} fallback={<FileText size={16} />} />
        </span>
        <Link
          to={`/p/${h.page.id}`}
          className="min-w-0 truncate text-ui-title font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-focus"
        >
          {dbPrefix(h.page) && <span className="text-secondary">{dbPrefix(h.page)}</span>}
          <Highlighted text={title} matches={h.page.title ? h.titleMatches : []} />
        </Link>
        {h.verification ? (
          // M3 검토 L2: 페이지와 같은 검증 배지(검토 필요·기한 지남 포함)
          <VerificationBadge v={h.verification} />
        ) : (
          h.verified && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-status-verified-bg px-1.5 text-ui-caption font-semibold text-status-verified">
              <BadgeCheck aria-hidden size={12} />
              {t('verify.verified')}
            </span>
          )
        )}
      </div>
      <p className="m-0 mt-0.5 truncate pl-7 text-ui-caption text-tertiary">
        {pathText(h.path, h.page.teamspace)}
      </p>
      {h.snippets.length > 0 && (
        <ul className="m-0 mt-2 flex list-none flex-col gap-1 pl-7">
          {h.snippets.map((s, i) => (
            <li key={i}>
              <Link
                to={`/p/${h.page.id}${s.blockId ? `#b-${s.blockId}` : ''}`}
                className="line-clamp-2 rounded-xs text-ui-body-sm text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
              >
                {s.field !== 'body' && (
                  <span className="mr-1 text-ui-caption text-tertiary">
                    [{s.field === 'comment' ? t('search.inComment') : t('search.inDb')}]
                  </span>
                )}
                <Highlighted text={s.text} matches={s.matches} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 mt-2 flex items-center gap-1 pl-7 text-ui-caption text-tertiary">
        {h.updatedBy && (
          <Avatar
            userId={h.updatedBy.id}
            name={h.updatedBy.name}
            src={avatarSrc(h.updatedBy.avatarUrl)}
            size={20}
          />
        )}
        {t('search.updatedBy', {
          name: h.updatedBy?.name ?? t('noti.someone'),
          date: when(h.updatedAt),
        })}
      </p>
    </article>
  );
}
