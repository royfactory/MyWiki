import type { ImportReport, IoError, IoJobStatus } from '@libro/shared';
import { cn } from '@libro/ui';
import { ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { ApiError } from '../../api/client';
import { errorText, LOCALE, t, type MessageKey } from '../../i18n';
import { fmtDateTime } from '../../lib/format';

// IO-01~06 공용: 대화상자 상태, 진행 막대, 경고·오류 문구

/** 가져오기 대화상자를 연 곳 */
export type ImportEntry =
  | { kind: 'teamspace'; teamspaceId: string; name: string }
  | { kind: 'private' }
  | { kind: 'page'; pageId: string; title: string; mode?: 'child' | 'append' | 'replace' };

type IoDialog =
  { kind: 'import'; entry: ImportEntry } | { kind: 'export'; pageId: string; title: string } | null;

export const useIoDialogs = create<{
  dialog: IoDialog;
  openImport: (entry: ImportEntry) => void;
  openExport: (pageId: string, title: string) => void;
  close: () => void;
}>((set) => ({
  dialog: null,
  openImport: (entry) => set({ dialog: { kind: 'import', entry } }),
  openExport: (pageId, title) => set({ dialog: { kind: 'export', pageId, title } }),
  close: () => set({ dialog: null }),
}));

/** 06 진행 막대: 트랙 border.default, 채움 action.primary. 값을 모르면 aria-valuenow 없음 */
export function ProgressBar({ value, label }: { value: number | null; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(value !== null ? { 'aria-valuenow': Math.round(value) } : {})}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          'h-full rounded-full bg-action-primary transition-[width] duration-[var(--motion-panel)]',
          value === null && 'w-1/3 animate-pulse',
        )}
        style={value !== null ? { width: `${Math.max(2, Math.min(100, value))}%` } : undefined}
      />
    </div>
  );
}

const STATUS_KEY: Record<IoJobStatus, MessageKey> = {
  queued: 'io.status.queued',
  running: 'io.status.running',
  done: 'io.status.done',
  failed: 'io.status.failed',
  canceled: 'io.status.canceled',
};
export const statusText = (s: IoJobStatus) => t(STATUS_KEY[s]);

export function StatusBadge({ status }: { status: IoJobStatus }) {
  // L9: 취소됨은 중립, 진행 중만 강조 색
  const tone =
    status === 'done' || status === 'canceled'
      ? 'bg-subtle text-primary'
      : status === 'failed'
        ? 'bg-subtle text-danger'
        : 'bg-mention text-link';
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-xs border border-line-floating px-1.5 text-ui-caption font-semibold',
        tone,
      )}
    >
      {statusText(status)}
    </span>
  );
}

/** 작업 실패 원인 (job.error.code) */
export const jobErrorText = (e: IoError | null) =>
  e ? t(`io.error.${e.code}` as MessageKey) : t('io.error.INTERNAL');

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** 요청 오류: 429 JOB_LIMIT(details.max) · 413 FILE_TOO_LARGE(details.maxBytes)는 숫자를 넣어 안내 */
export function requestErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'JOB_LIMIT') return t('io.jobLimit', { max: Number(e.details?.max ?? 3) });
    if (e.code === 'FILE_TOO_LARGE' && typeof e.details?.maxBytes === 'number')
      return t('io.tooLarge', { mb: mb(e.details.maxBytes) });
  }
  return errorText(e);
}

export const fmtBytes = (n: number | null) => {
  if (n === null) return '—';
  const nf = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
  if (n < 1024) return `${nf.format(n)} B`;
  if (n < 1024 * 1024) return `${nf.format(n / 1024)} KB`;
  return `${nf.format(n / 1024 / 1024)} MB`;
};
export const fmtTime = (iso: string | null) => (iso ? fmtDateTime(iso) : '—');

/** 가져오기 결과 요약: 페이지 수·파일 수·경고(code별, 상세 펼치기)·권한 안내 */
export function ImportReportView({ report }: { report: ImportReport }) {
  const warnId = useId();
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-ui-body text-primary">
        {t('io.result.summary', {
          pages: t('io.result.pages', { count: report.pageCount }),
          files: t('io.result.files', { count: report.fileCount }),
        })}
      </p>
      {report.warnings.length > 0 && (
        <section aria-labelledby={warnId} className="flex flex-col gap-1">
          <h3 id={warnId} className="m-0 text-ui-body-sm font-semibold text-primary">
            {t('io.result.warnings')}
          </h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {report.warnings.map((w) => (
              <WarningRow key={w.code} code={w.code} count={w.count} details={w.details} />
            ))}
          </ul>
        </section>
      )}
      <p className="m-0 rounded-sm bg-subtle px-3 py-2 text-ui-body-sm text-secondary">
        {t('io.result.noPermissions')}
      </p>
    </div>
  );
}

function WarningRow({ code, count, details }: { code: string; count: number; details: string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const text = t(`io.warning.${code}` as MessageKey, { count });
  if (!details.length) return <li className="py-1 pl-6 text-ui-body-sm text-primary">{text}</li>;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1 rounded-sm py-1 text-left text-ui-body-sm text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
      >
        <ChevronRight
          size={16}
          aria-hidden
          className={cn('shrink-0 text-tertiary transition-transform', open && 'rotate-90')}
        />
        {text}
      </button>
      {open && (
        <ul id={id} className="m-0 ml-6 list-disc pl-4 text-ui-caption text-secondary">
          {details.map((d, i) => (
            <li key={i} className="break-all">
              {d}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Field({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-ui-body-sm font-semibold text-primary">{legend}</legend>
      {children}
    </fieldset>
  );
}

/** 라디오 한 줄 (라벨 + 설명). 브라우저 기본 radio — 방향키로 고른다 */
export function Radio({
  name,
  value,
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: (v: string) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn('flex items-start gap-2', disabled && 'opacity-50')}>
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="mt-0.5 size-4 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
      <div className="min-w-0">
        <label htmlFor={id} className="text-ui-body text-primary">
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="m-0 text-ui-caption text-tertiary">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}
