import { AUDIT_ACTIONS, type AuditAction, type AuditLogDto } from '@libro/shared';
import { Avatar, Button, Input, Select, Skeleton, useToast } from '@libro/ui';
import { ChevronRight, Download } from 'lucide-react';
import { Fragment, useState } from 'react';
import { exportAuditLogs, useAuditLogs, type AuditFilter } from '../../api/admin';
import { t, type MessageKey } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import type { PickedSubject } from '../sharing/SubjectSearch';
import { adminError, fmtDateTime, MoreButton, td, th, useNarrow } from './common';
import { TargetPicker } from './MembersAdmin';

// ADM-04 감사 로그: 기간·행위자·종류 필터, 커서, 행 상세(data 요약), CSV 내보내기. 수정·삭제는 없다

const CATEGORIES = [
  'page.',
  'access_request.',
  'member.',
  'workspace.',
  'teamspace.',
  'group.',
] as const;

const isKnown = (a: string): a is AuditAction => (AUDIT_ACTIONS as readonly string[]).includes(a);
export const actionLabel = (a: string) =>
  isKnown(a) ? t(`admin.audit.action.${a}` as MessageKey) : a;

/** data 값 한 줄 요약 */
function brief(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}
export const summarize = (data: Record<string, unknown>) =>
  Object.entries(data)
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${brief(v)}`)
    .join(' · ');

/** yyyy-mm-dd(이 기기 시간대) → ISO. to는 그 날 끝(다음 날 0시, 미포함) */
const dayStart = (d: string, plusDays = 0) => {
  const x = new Date(`${d}T00:00:00`);
  x.setDate(x.getDate() + plusDays);
  return x.toISOString();
};

export function AuditAdmin() {
  const narrow = useNarrow();
  const toast = useToast();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [actor, setActor] = useState<PickedSubject | null>(null);
  const [action, setAction] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const rangeBad = !!(from && to && from > to);
  const filter: AuditFilter = {
    ...(from ? { from: dayStart(from) } : {}),
    ...(to && !rangeBad ? { to: dayStart(to, 1) } : {}),
    ...(actor ? { actorId: actor.id } : {}),
    ...(action ? { action } : {}),
  };
  const list = useAuditLogs(filter);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const doExport = () => {
    setExporting(true);
    exportAuditLogs(filter)
      .then(() => toast.show({ message: t('admin.audit.exported') }))
      .catch((e: unknown) => toast.show({ message: adminError(e), tone: 'danger' }))
      .finally(() => setExporting(false));
  };

  const actorCell = (l: AuditLogDto) =>
    l.actor ? (
      <span className="flex min-w-0 items-center gap-2">
        <Avatar
          userId={l.actor.id}
          name={l.actor.name}
          src={avatarSrc(l.actor.avatarUrl)}
          size={20}
        />
        <span className="truncate">{l.actor.name}</span>
      </span>
    ) : (
      <span className="text-secondary">{t('admin.audit.system')}</span>
    );
  const detail = (l: AuditLogDto) => (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-ui-body-sm">
      <dt className="text-secondary">{t('admin.audit.target')}</dt>
      <dd className="m-0 font-mono text-ui-caption break-all text-primary">
        {l.targetType ?? '—'} {l.targetId ?? ''}
      </dd>
      <dt className="text-secondary">{t('admin.audit.ip')}</dt>
      <dd className="m-0 text-primary">{l.ip ?? '—'}</dd>
      {Object.entries(l.data).map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-secondary">{k}</dt>
          <dd className="m-0">
            <pre className="m-0 max-h-48 overflow-auto rounded-sm bg-subtle px-2 py-1 font-mono text-ui-caption whitespace-pre-wrap break-all text-primary">
              {typeof v === 'string' ? v : JSON.stringify(v, null, 2)}
            </pre>
          </dd>
        </Fragment>
      ))}
    </dl>
  );
  const toggle = (l: AuditLogDto) => (
    <button
      type="button"
      aria-expanded={open === l.id}
      aria-controls={`audit-${l.id}`}
      onClick={() => setOpen(open === l.id ? null : l.id)}
      className="inline-flex size-7 items-center justify-center rounded-sm text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
    >
      <ChevronRight
        size={16}
        aria-hidden
        className={open === l.id ? 'rotate-90 transition-transform' : 'transition-transform'}
      />
      <span className="sr-only">{t('admin.audit.details', { action: actionLabel(l.action) })}</span>
    </button>
  );

  return (
    <div className="flex flex-col gap-4">
      <div
        role="search"
        aria-label={t('admin.audit.filters')}
        className="flex flex-wrap items-end gap-3"
      >
        <Input
          label={t('admin.audit.from')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="w-40"
        />
        <Input
          label={t('admin.audit.to')}
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          error={rangeBad ? t('admin.audit.rangeBad') : null}
          className="w-40"
        />
        <div className="w-full sm:w-64">
          <TargetPicker
            target={actor}
            onPick={setActor}
            label={t('admin.audit.actor')}
            autoFocus={false}
          />
        </div>
        <Select
          label={t('admin.audit.action')}
          value={action}
          onChange={(e) => setAction(e.target.value)}
          options={[
            { value: '', label: t('admin.filter.all') },
            ...CATEGORIES.map((c) => ({
              value: c,
              label: t(`admin.audit.category.${c.slice(0, -1)}` as MessageKey),
            })),
            ...AUDIT_ACTIONS.map((a) => ({ value: a, label: `· ${actionLabel(a)}` })),
          ]}
          className="w-56"
        />
        <Button onClick={doExport} loading={exporting} className="ml-auto">
          <Download size={14} aria-hidden />
          {t('admin.audit.export')}
        </Button>
      </div>
      {list.isPending ? (
        <Skeleton height={200} />
      ) : list.isError ? (
        <p role="alert" className="text-ui-body text-danger">
          {adminError(list.error)}
        </p>
      ) : !items.length ? (
        <p className="text-ui-body text-tertiary">{t('admin.audit.empty')}</p>
      ) : narrow ? (
        <ul aria-label={t('admin.audit.title')} className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((l) => (
            <li key={l.id} className="rounded-lg border border-line p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="m-0 text-ui-body font-semibold text-primary">
                    {actionLabel(l.action)}
                  </p>
                  <p className="m-0 text-ui-caption text-tertiary">{fmtDateTime(l.createdAt)}</p>
                </div>
                {toggle(l)}
              </div>
              <div className="mt-1 text-ui-body-sm text-primary">{actorCell(l)}</div>
              <p className="m-0 mt-1 truncate text-ui-caption text-secondary">
                {summarize(l.data)}
              </p>
              {open === l.id && (
                <div id={`audit-${l.id}`} className="mt-2">
                  {detail(l)}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse">
            <caption className="sr-only">{t('admin.audit.title')}</caption>
            <colgroup>
              <col className="w-10" />
              <col className="w-44" />
              <col className="w-40" />
              <col className="w-52" />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={th}>
                  <span className="sr-only">{t('admin.audit.detailsCol')}</span>
                </th>
                <th scope="col" className={th}>
                  {t('admin.audit.time')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.audit.actor')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.audit.action')}
                </th>
                <th scope="col" className={th}>
                  {t('admin.audit.summary')}
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <Fragment key={l.id}>
                  <tr>
                    <td className={td}>{toggle(l)}</td>
                    <td className={`${td} text-ui-body-sm whitespace-nowrap text-secondary`}>
                      {fmtDateTime(l.createdAt)}
                    </td>
                    <td className={`${td} text-ui-body-sm`}>{actorCell(l)}</td>
                    <td className={`${td} text-ui-body-sm`}>{actionLabel(l.action)}</td>
                    <td
                      className={`${td} truncate text-ui-caption text-secondary`}
                      title={summarize(l.data)}
                    >
                      {summarize(l.data)}
                    </td>
                  </tr>
                  {open === l.id && (
                    <tr id={`audit-${l.id}`}>
                      <td className={td} />
                      <td colSpan={4} className={`${td} bg-subtle`}>
                        {detail(l)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreButton
        hasNext={!!list.hasNextPage}
        loading={list.isFetchingNextPage}
        onMore={() => void list.fetchNextPage()}
      />
    </div>
  );
}
