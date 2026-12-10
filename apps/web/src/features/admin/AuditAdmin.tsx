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
import { zonedDayStartIso } from '../../lib/format';

// ADM-04 감사 로그: 기간·행위자·종류 필터, 커서, 행 상세(data 요약), CSV 내보내기. 수정·삭제는 없다

/** 종류 묶음: AUDIT_ACTIONS의 접두사에서 만든다 (새 종류가 생겨도 묶음이 빠지지 않게) */
const CATEGORIES = [...new Set(AUDIT_ACTIONS.map((a) => a.split('.')[0]!))];

const isKnown = (a: string): a is AuditAction => (AUDIT_ACTIONS as readonly string[]).includes(a);
export const actionLabel = (a: string) =>
  isKnown(a) ? t(`admin.audit.action.${a}` as MessageKey) : a;

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);
const roleName = (v: unknown) =>
  typeof v === 'string' && ['view', 'comment', 'edit', 'full'].includes(v)
    ? t(`role.${v}` as MessageKey)
    : (str(v) ?? '');
const subjectName = (v: unknown) =>
  v === 'group'
    ? t('admin.audit.subject.group')
    : v === 'workspace'
      ? t('admin.audit.subject.workspace')
      : t('admin.audit.subject.user');
/** 설정 키 → 화면 이름 (ADM-03) */
const SETTING_LABEL: Record<string, MessageKey> = {
  name: 'admin.ws.name',
  teamspaceCreation: 'admin.ws.teamspaceCreation',
  maxFileMb: 'admin.ws.maxFileMb',
  trashDays: 'admin.ws.trashDays',
  reviewMonths: 'admin.ws.reviewMonths',
  emailDefault: 'admin.ws.emailDefault',
};
const settingValue = (v: unknown) =>
  v === 'all'
    ? t('admin.ws.creationAll')
    : v === 'admins'
      ? t('admin.ws.creationAdmins')
      : typeof v === 'boolean'
        ? t(v ? 'admin.audit.on' : 'admin.audit.off')
        : (str(v) ?? '—');

/**
 * ADM·M5 검토 M5: 표·카드에는 종류별 사람이 읽는 요약(i18n). 원본 data(JSON)는 펼친 상세에만.
 * 서버 data에 이름은 없다(대상 ID만) — 있는 값(역할·형식·행 수·전후 값)만 문장으로
 */
export function auditSummary(l: Pick<AuditLogDto, 'action' | 'data'>): string {
  const d = l.data;
  switch (l.action) {
    case 'page.grant_added':
    case 'page.grant_changed':
    case 'page.grant_removed':
      return t(`admin.audit.sum.${l.action.split('.')[1]}` as MessageKey, {
        subject: subjectName(d.subjectType),
        role: roleName(d.role),
      });
    case 'page.inherit_changed':
      return d.inherit
        ? t('admin.audit.sum.inheritOn')
        : t('admin.audit.sum.inheritOff', { count: Number(d.copied ?? 0) });
    case 'access_request.approved':
      return t('admin.audit.sum.approved', { role: roleName(d.role) });
    case 'page.verified':
      return t('admin.audit.sum.verified', { count: Number(d.months ?? 0) });
    case 'page.imported':
      return t('admin.audit.sum.imported', {
        kind: str(d.kind) ?? '',
        name: str(d.sourceName) ?? '—',
      });
    case 'page.exported':
      return d.includeChildren
        ? t('admin.audit.sum.exportedChildren', { kind: (str(d.kind) ?? '').toUpperCase() })
        : t('admin.audit.sum.exported', { kind: (str(d.kind) ?? '').toUpperCase() });
    case 'db.csv_imported':
      return t(d.mode === 'append' ? 'admin.audit.sum.csvAppended' : 'admin.audit.sum.csvNew', {
        count: Number(d.rows ?? 0),
      });
    case 'db.csv_exported':
      return t('admin.audit.sum.csvExported', { count: Number(d.rows ?? 0) });
    case 'member.role_changed':
      return t('admin.audit.sum.roleChanged', {
        from: str(d.from) ? t(`admin.role.${str(d.from)}` as MessageKey) : '—',
        to: str(d.to ?? d.role) ? t(`admin.role.${str(d.to ?? d.role)}` as MessageKey) : '—',
      });
    case 'member.private_transferred':
      return t('admin.audit.sum.privateTransferred', { count: Number(d.pageCount ?? 0) });
    case 'workspace.settings_changed': {
      const after = (d.after ?? {}) as Record<string, unknown>;
      const before = (d.before ?? {}) as Record<string, unknown>;
      return Object.keys(after)
        .map((k) =>
          t('admin.audit.sum.settingChange', {
            name: SETTING_LABEL[k] ? t(SETTING_LABEL[k]) : k,
            from: settingValue(before[k]),
            to: settingValue(after[k]),
          }),
        )
        .join(' · ');
    }
    default: {
      // 이름이 있으면 그것만 (그룹·팀스페이스 이름 등)
      const name = str(d.name) ?? str(d.title);
      return name ?? '';
    }
  }
}

/** yyyy-mm-dd(사용자 프로필 시간대) → ISO. to는 그 날 끝(다음 날 0시, 미포함) */
const dayStart = (d: string, plusDays = 0) => zonedDayStartIso(d, plusDays);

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
      {auditSummary(l) && (
        <>
          <dt className="text-secondary">{t('admin.audit.summary')}</dt>
          <dd className="m-0 text-primary">{auditSummary(l)}</dd>
        </>
      )}
      <dt className="text-secondary">{t('admin.audit.raw')}</dt>
      <dd className="m-0">
        <pre className="m-0 max-h-48 overflow-auto rounded-sm bg-canvas px-2 py-1 font-mono text-ui-caption whitespace-pre-wrap break-all text-primary">
          {JSON.stringify(l.data, null, 2)}
        </pre>
      </dd>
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
          // ADM·M5 검토 L11: 묶음별 optgroup (묶음 전체 = 접두사 필터)
          options={[
            { value: '', label: t('admin.filter.all') },
            ...CATEGORIES.flatMap((c) => {
              const group = t(`admin.audit.group.${c}` as MessageKey);
              return [
                { value: `${c}.`, label: t(`admin.audit.category.${c}` as MessageKey), group },
                ...AUDIT_ACTIONS.filter((a) => a.startsWith(`${c}.`)).map((a) => ({
                  value: a,
                  label: actionLabel(a),
                  group,
                })),
              ];
            }),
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
              <p className="m-0 mt-1 truncate text-ui-caption text-secondary">{auditSummary(l)}</p>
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
                      title={auditSummary(l)}
                    >
                      {auditSummary(l)}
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
