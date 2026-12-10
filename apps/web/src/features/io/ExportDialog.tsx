import type { ExportKind } from '@libro/shared';
import { Button, Checkbox, Dialog, Select, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { downloadExport, retryExport, startExport, useExportJob } from '../../api/io';
import { t } from '../../i18n';
import {
  Field,
  fmtBytes,
  fmtTime,
  jobErrorText,
  ProgressBar,
  Radio,
  requestErrorText,
} from './common';

// IO-04·05 내보내기 대화상자: Markdown(하위 포함 → zip, 첨부 포함) · PDF(하위 포함, 용지·방향·배율)
// → 진행률 → 다운로드(24시간)

const SCALES = ['0.5', '0.75', '0.9', '1', '1.1', '1.25', '1.5', '2'];

export function ExportDialog({
  pageId,
  title,
  onClose,
}: {
  pageId: string;
  title: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<ExportKind>('pdf');
  const [includeChildren, setChildren] = useState(false);
  const [includeAttachments, setAttachments] = useState(false);
  const [paper, setPaper] = useState<'A4' | 'Letter'>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [scale, setScale] = useState('1');
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const job = useExportJob(jobId).data;
  const done = job?.status === 'done';
  const failed = job?.status === 'failed' || job?.status === 'canceled';

  const start = () => {
    setBusy(true);
    setError(null);
    startExport(qc, {
      kind,
      pageId,
      options: {
        includeChildren,
        includeAttachments: kind === 'markdown' && includeAttachments,
        paper,
        orientation,
        scale: Number(scale),
      },
    })
      .then((j) => setJobId(j.id))
      .catch((e: unknown) => setError(requestErrorText(e)))
      .finally(() => setBusy(false));
  };
  const download = () => {
    if (!job) return;
    downloadExport(job.id).catch((e: unknown) =>
      toast.show({ message: requestErrorText(e), tone: 'danger' }),
    );
  };

  const footer = !jobId ? (
    <>
      <Button variant="ghost" onClick={onClose}>
        {t('common.cancel')}
      </Button>
      <Button variant="primary" loading={busy} onClick={start}>
        {t('io.export.start')}
      </Button>
    </>
  ) : done ? (
    <>
      <Button variant="ghost" onClick={onClose}>
        {t('common.close')}
      </Button>
      <Button variant="primary" onClick={download}>
        {t('io.download')}
      </Button>
    </>
  ) : failed ? (
    <>
      <Button variant="ghost" onClick={onClose}>
        {t('common.close')}
      </Button>
      {job.retryable && (
        <Button
          variant="primary"
          onClick={() =>
            void retryExport(qc, job.id)
              .then((j) => setJobId(j.id))
              .catch((e: unknown) => toast.show({ message: requestErrorText(e), tone: 'danger' }))
          }
        >
          {t('io.retry')}
        </Button>
      )}
    </>
  ) : (
    <Button variant="ghost" onClick={onClose}>
      {t('io.runInBackground')}
    </Button>
  );

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('io.export.title')}
      description={title || t('page.untitled')}
      closeLabel={t('common.close')}
      size="md"
      footer={footer}
    >
      {!jobId ? (
        <div className="flex flex-col gap-5">
          <Field legend={t('io.export.format')}>
            <Radio
              name="io-export-kind"
              value="pdf"
              checked={kind === 'pdf'}
              onChange={() => setKind('pdf')}
              label={t('io.export.pdf')}
              hint={t('io.export.pdfHint')}
            />
            <Radio
              name="io-export-kind"
              value="markdown"
              checked={kind === 'markdown'}
              onChange={() => setKind('markdown')}
              label={t('io.export.markdown')}
              hint={t('io.export.markdownHint')}
            />
          </Field>
          <div className="flex flex-col gap-2">
            <Checkbox
              checked={includeChildren}
              onCheckedChange={setChildren}
              label={t('io.export.includeChildren')}
            />
            {kind === 'markdown' && (
              <Checkbox
                checked={includeAttachments}
                onCheckedChange={setAttachments}
                label={t('io.export.includeAttachments')}
              />
            )}
            <p className="m-0 text-ui-caption text-tertiary">{t('io.export.hiddenHint')}</p>
          </div>
          {kind === 'pdf' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Select
                label={t('io.export.paper')}
                value={paper}
                onChange={(e) => setPaper(e.target.value as 'A4' | 'Letter')}
                options={[
                  { value: 'A4', label: 'A4' },
                  { value: 'Letter', label: 'Letter' },
                ]}
              />
              <Select
                label={t('io.export.orientation')}
                value={orientation}
                onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}
                options={[
                  { value: 'portrait', label: t('io.export.portrait') },
                  { value: 'landscape', label: t('io.export.landscape') },
                ]}
              />
              <Select
                label={t('io.export.scale')}
                value={scale}
                onChange={(e) => setScale(e.target.value)}
                options={SCALES.map((s) => ({
                  value: s,
                  label: `${Math.round(Number(s) * 100)}%`,
                }))}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="m-0 text-ui-body-sm text-danger">
              {error}
            </p>
          )}
        </div>
      ) : done ? (
        <div role="status" className="flex flex-col gap-2">
          <p className="m-0 text-ui-body font-semibold text-primary">{t('io.export.done')}</p>
          <p className="m-0 text-ui-body-sm break-all text-primary">
            {job.fileName} · {fmtBytes(job.size)}
            {job.pageCount !== null && ` · ${t('io.export.pages', { count: job.pageCount })}`}
          </p>
          <p className="m-0 text-ui-caption text-tertiary">
            {t('io.export.expires', { at: fmtTime(job.expiresAt) })}
          </p>
        </div>
      ) : failed ? (
        <div role="alert" className="flex flex-col gap-1">
          <p className="m-0 text-ui-body font-semibold text-danger">{t('io.export.failed')}</p>
          <p className="m-0 text-ui-body-sm text-primary">{jobErrorText(job.error)}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-ui-body text-primary">
            {job?.status === 'running' ? t('io.export.running') : t('io.status.queued')}
          </p>
          <ProgressBar value={job ? job.progress : null} label={t('io.export.progress')} />
          <p className="m-0 text-ui-caption text-tertiary">{t('io.backgroundHint')}</p>
        </div>
      )}
    </Dialog>
  );
}
