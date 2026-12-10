import type { ExportJobDto, ImportJobDto } from '@libro/shared';
import { Button, cn, Skeleton, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileDown, FileUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  downloadExport,
  isTerminal,
  retryExport,
  retryImport,
  useExportJobs,
  useImportJobs,
} from '../../api/io';
import { qk } from '../../api/keys';
import { t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import {
  fmtBytes,
  fmtTime,
  ImportReportView,
  jobErrorText,
  ProgressBar,
  requestErrorText,
  StatusBadge,
} from './common';

// IO-06 내 작업: 가져오기·내보내기 상태, 진행률, 재시도, 다운로드(24시간), 만료. ?job=<id>면 그 행으로

type Row = { type: 'import'; job: ImportJobDto } | { type: 'export'; job: ExportJobDto };

export function JobsPage() {
  useDocumentTitle(t('io.jobs.title'));
  const imports = useImportJobs();
  const exports = useExportJobs();
  const [params] = useSearchParams();
  const focusId = params.get('job');
  const rows: Row[] = [
    ...(imports.data ?? []).map((job) => ({ type: 'import' as const, job })),
    ...(exports.data ?? []).map((job) => ({ type: 'export' as const, job })),
  ].sort((a, b) => b.job.createdAt.localeCompare(a.job.createdAt));
  const pending = imports.isPending || exports.isPending;
  const error = imports.error ?? exports.error;
  return (
    <div className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-4 py-10 sm:px-6">
      <h1 className="text-doc-h1 font-bold text-primary">{t('io.jobs.title')}</h1>
      <p className="mt-1 text-ui-body-sm text-secondary">{t('io.jobs.desc')}</p>
      <div className="mt-6">
        {pending ? (
          <Skeleton height={160} />
        ) : error ? (
          <p role="alert" className="text-ui-body text-danger">
            {requestErrorText(error)}
          </p>
        ) : !rows.length ? (
          <p className="text-ui-body text-tertiary">{t('io.jobs.empty')}</p>
        ) : (
          <ul aria-label={t('io.jobs.title')} className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((r) => (
              <JobRow key={r.job.id} row={r} focused={r.job.id === focusId} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function JobRow({ row, focused }: { row: Row; focused: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const ref = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useState(focused);
  const { job } = row;
  useEffect(() => {
    if (focused) {
      ref.current?.scrollIntoView?.({ block: 'center' });
      ref.current?.focus();
    }
  }, [focused]);
  const fail = (e: unknown) => toast.show({ message: requestErrorText(e), tone: 'danger' });
  const expired =
    row.type === 'export' && !!row.job.expiresAt && new Date(row.job.expiresAt) < new Date();
  const name =
    row.type === 'import'
      ? (row.job.sourceName ?? t('io.jobs.untitledImport'))
      : (row.job.fileName ?? t('io.jobs.pendingExport'));
  const kindLabel =
    row.type === 'import'
      ? t('io.jobs.importOf', { format: t(`io.format.${row.job.kind}`) })
      : t('io.jobs.exportOf', {
          format: row.job.kind === 'pdf' ? t('io.export.pdf') : t('io.export.markdown'),
        });
  return (
    <li
      ref={ref}
      tabIndex={-1}
      aria-label={`${kindLabel}, ${name}`}
      className={cn(
        'rounded-lg border p-3 focus-visible:outline-2 focus-visible:outline-focus',
        focused ? 'border-action-primary' : 'border-line',
      )}
    >
      <div className="flex flex-wrap items-start gap-3">
        <span aria-hidden className="mt-0.5 text-tertiary">
          {row.type === 'import' ? <FileUp size={18} /> : <FileDown size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 flex flex-wrap items-center gap-2 text-ui-body text-primary">
            <span className="truncate font-semibold">{name}</span>
            <StatusBadge status={job.status} />
            {expired && (
              <span className="text-ui-caption text-tertiary">{t('io.jobs.expired')}</span>
            )}
          </p>
          <p className="m-0 text-ui-caption text-tertiary">
            {kindLabel} · {fmtTime(job.createdAt)}
            {row.type === 'export' && row.job.status === 'done' && ` · ${fmtBytes(row.job.size)}`}
          </p>
          {!isTerminal(job.status) && (
            <div className="mt-2">
              <ProgressBar value={job.progress} label={t('io.jobs.progressOf', { name })} />
            </div>
          )}
          {job.status === 'failed' && (
            <p className="m-0 mt-1 text-ui-body-sm text-danger">{jobErrorText(job.error)}</p>
          )}
          {row.type === 'export' && row.job.status === 'done' && !expired && (
            <p className="m-0 mt-1 text-ui-caption text-tertiary">
              {t('io.export.expires', { at: fmtTime(row.job.expiresAt) })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {job.status === 'failed' && job.retryable && (
            <Button
              size="sm"
              onClick={() =>
                void (row.type === 'import' ? retryImport(qc, job.id) : retryExport(qc, job.id))
                  .then(() =>
                    qc.invalidateQueries({
                      queryKey: row.type === 'import' ? qk.importJobs : qk.exportJobs,
                    }),
                  )
                  .catch(fail)
              }
            >
              {t('io.retry')}
            </Button>
          )}
          {row.type === 'export' && row.job.status === 'done' && !expired && (
            <Button size="sm" onClick={() => void downloadExport(job.id).catch(fail)}>
              <Download size={14} aria-hidden />
              {t('io.download')}
            </Button>
          )}
          {row.type === 'import' && row.job.status === 'done' && row.job.rootPageId && (
            <Button size="sm" onClick={() => nav(`/p/${row.job.rootPageId}`)}>
              {t('io.open')}
            </Button>
          )}
          {row.type === 'import' && row.job.report && (
            <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
              {t('io.jobs.details')}
            </Button>
          )}
        </div>
      </div>
      {open && row.type === 'import' && row.job.report && (
        <div className="mt-3 border-t border-line pt-3">
          <ImportReportView report={row.job.report} />
        </div>
      )}
    </li>
  );
}
