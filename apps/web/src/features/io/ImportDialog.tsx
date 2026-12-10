import { importMaxBytes, type ImportKind, type ImportTarget } from '@libro/shared';
import { Button, cn, Dialog, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router';
import { retryImport, startImport, uploadImportSource, useImportJob } from '../../api/io';
import { qk } from '../../api/keys';
import { openCsvImport } from '../database/actions';
import { t } from '../../i18n';
import {
  Field,
  fmtBytes,
  ImportReportView,
  jobErrorText,
  ProgressBar,
  Radio,
  requestErrorText,
  type ImportEntry,
} from './common';

// IO-01·02·03 가져오기 대화상자: 형식 → 파일(선택·끌어 놓기, 크기·확장자 사전 검사) → 업로드 진행률
// → POST /imports → 작업 진행률(job.progress) → 결과 요약(페이지·파일 수, 경고, 권한 안내) + 열기

type Format = ImportKind | 'csv';
const EXT: Record<ImportKind, string[]> = {
  markdown: ['.md', '.markdown', '.zip'],
  docx: ['.docx'],
  confluence: ['.zip'],
};
const extOf = (name: string) => {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
};
/** 기존 페이지 본문에 넣을 수 있는 것: .md 하나·.docx (zip은 하위로) */
const canFillPage = (kind: ImportKind, file: File | null) =>
  kind === 'docx' || (kind === 'markdown' && !!file && extOf(file.name) !== '.zip');

export function checkImportFile(kind: ImportKind, file: File): string | null {
  if (!EXT[kind].includes(extOf(file.name)))
    return t('io.import.badExt', { ext: EXT[kind].join(', ') });
  if (file.size > importMaxBytes(kind))
    return t('io.tooLarge', { mb: importMaxBytes(kind) / 1024 / 1024 });
  if (file.size === 0) return t('io.import.empty');
  return null;
}

type Placement = 'child' | 'append' | 'replace';

function targetOf(entry: ImportEntry, placement: Placement): ImportTarget {
  if (entry.kind === 'teamspace') return { teamspaceId: entry.teamspaceId };
  if (entry.kind === 'private') return { private: true };
  return placement === 'child'
    ? { parentId: entry.pageId }
    : { pageId: entry.pageId, mode: placement };
}

export function ImportDialog({ entry, onClose }: { entry: ImportEntry; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [format, setFormat] = useState<Format>('markdown');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [placement, setPlacement] = useState<Placement>(
    entry.kind === 'page' ? (entry.mode ?? 'child') : 'child',
  );
  const [phase, setPhase] = useState<'pick' | 'upload' | 'job'>('pick');
  const [uploaded, setUploaded] = useState(0);
  const [jobId, setJobId] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const job = useImportJob(jobId).data;
  const kind: ImportKind | null = format === 'csv' ? null : format;

  useEffect(() => () => abort.current?.abort(), []);
  // ADM·M5 검토 H3: 업로드 중 닫기는 실제로 취소 → 확인을 받는다
  const [confirmCancel, setConfirmCancel] = useState(false);
  const requestClose = () => (phase === 'upload' ? setConfirmCancel(true) : onClose());
  useEffect(() => {
    if (phase !== 'upload') setConfirmCancel(false);
  }, [phase]);
  // M3: 단계가 바뀌면 사라진 버튼 대신 상시 상태 영역으로, 끝나면 기본 동작으로 포커스
  const statusRef = useRef<HTMLParagraphElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);

  const choose = (f: File | null) => {
    setRequestError(null);
    if (!f || !kind) return;
    const err = checkImportFile(kind, f);
    setFile(err ? null : f);
    setFileError(err);
    if (!err && entry.kind === 'page' && placement !== 'child' && !canFillPage(kind, f))
      setPlacement('child');
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    choose(e.dataTransfer.files[0] ?? null);
  };

  const start = async () => {
    if (!kind || !file) return;
    setPhase('upload');
    setUploaded(0);
    setRequestError(null);
    abort.current = new AbortController();
    try {
      const uploadId = await uploadImportSource(kind, file, setUploaded, abort.current.signal);
      const j = await startImport(qc, { kind, uploadId, target: targetOf(entry, placement) });
      setJobId(j.id);
      setPhase('job');
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
      setPhase('pick');
      setRequestError(requestErrorText(e));
    }
  };

  const done = job?.status === 'done';
  // 이벤트를 놓치고 다시 물어서 끝난 경우에도 트리·본문을 새로 (멱등)
  useEffect(() => {
    if (!done) return;
    void qc.invalidateQueries({ queryKey: qk.treeAll });
    if (job.target.pageId) void qc.invalidateQueries({ queryKey: qk.page(job.target.pageId) });
  }, [done, job, qc]);
  const failed = job?.status === 'failed' || job?.status === 'canceled';
  useEffect(() => {
    if (phase === 'pick') return;
    const id = setTimeout(() => (primaryRef.current ?? statusRef.current)?.focus(), 30);
    return () => clearTimeout(id);
  }, [phase, done, failed]);
  const statusText =
    phase === 'upload'
      ? t('io.import.uploading', { name: file?.name ?? '' })
      : done
        ? t('io.import.done')
        : failed
          ? t('io.import.failed')
          : phase === 'job'
            ? job?.status === 'queued'
              ? t('io.status.queued')
              : t('io.import.converting')
            : '';
  const where =
    entry.kind === 'teamspace'
      ? t('io.import.toTeamspace', { name: entry.name })
      : entry.kind === 'private'
        ? t('io.import.toPrivate')
        : t('io.import.toPage', { title: entry.title || t('page.untitled') });

  const footer =
    phase === 'pick' ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={!file || !kind} onClick={() => void start()}>
          {t('io.import.start')}
        </Button>
      </>
    ) : done ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
        {job.rootPageId && (
          <Button
            ref={primaryRef}
            variant="primary"
            onClick={() => {
              nav(`/p/${job.rootPageId}`);
              onClose();
            }}
          >
            {t('io.open')}
          </Button>
        )}
      </>
    ) : failed ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
        {job.retryable && (
          <Button
            ref={primaryRef}
            variant="primary"
            onClick={() =>
              void retryImport(qc, job.id)
                .then((j) => setJobId(j.id))
                .catch((e: unknown) => toast.show({ message: requestErrorText(e), tone: 'danger' }))
            }
          >
            {t('io.retry')}
          </Button>
        )}
      </>
    ) : phase === 'upload' ? (
      <Button variant="ghost" onClick={() => setConfirmCancel(true)}>
        {t('io.import.cancelUpload')}
      </Button>
    ) : (
      <Button variant="ghost" onClick={onClose}>
        {t('io.runInBackground')}
      </Button>
    );

  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && requestClose()}
        title={t('io.import.title')}
        description={where}
        closeLabel={t('common.close')}
        size="md"
        footer={footer}
      >
        <p
          ref={statusRef}
          role="status"
          tabIndex={-1}
          className={
            phase === 'pick'
              ? 'sr-only'
              : cn(
                  'm-0 mb-2 rounded-xs text-ui-body outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-focus',
                  failed
                    ? 'font-semibold text-danger'
                    : done
                      ? 'font-semibold text-primary'
                      : 'text-primary',
                )
          }
        >
          {statusText}
        </p>
        {phase === 'pick' && (
          <div className="flex flex-col gap-5">
            <Field legend={t('io.import.format')}>
              {(['markdown', 'docx', 'confluence', 'csv'] as const).map((f) => (
                <Radio
                  key={f}
                  name="io-format"
                  value={f}
                  checked={format === f}
                  onChange={(v) => {
                    setFormat(v as Format);
                    setFile(null);
                    setFileError(null);
                  }}
                  label={t(`io.format.${f}`)}
                  hint={t(`io.format.${f}Hint`)}
                />
              ))}
            </Field>
            {format === 'csv' ? (
              <div
                role="note"
                className="flex flex-col items-start gap-2 rounded-sm bg-subtle px-3 py-2"
              >
                <p className="m-0 text-ui-body-sm text-primary">{t('io.import.csvNote')}</p>
                <Button
                  size="sm"
                  onClick={() => {
                    // DB-08 CSV 가져오기 대화상자(M4)로 넘긴다
                    onClose();
                    openCsvImport(
                      entry.kind === 'teamspace'
                        ? { teamspaceId: entry.teamspaceId }
                        : entry.kind === 'private'
                          ? { private: true }
                          : { parentId: entry.pageId },
                    );
                  }}
                >
                  {t('io.import.csvOpen')}
                </Button>
              </div>
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center',
                    dragging ? 'border-action-primary bg-selection' : 'border-line-strong',
                  )}
                >
                  <Upload size={20} aria-hidden className="text-tertiary" />
                  <p className="m-0 text-ui-body-sm text-secondary">{t('io.import.drop')}</p>
                  <Button size="sm" onClick={() => inputRef.current?.click()}>
                    {t('io.import.pick')}
                  </Button>
                  <input
                    ref={inputRef}
                    type="file"
                    className="sr-only"
                    tabIndex={-1}
                    aria-label={t('io.import.pick')}
                    accept={kind ? EXT[kind].join(',') : undefined}
                    onChange={(e) => {
                      choose(e.target.files?.[0] ?? null);
                      e.target.value = '';
                    }}
                  />
                  <p className="m-0 text-ui-caption text-tertiary">
                    {t('io.import.rule', {
                      ext: kind ? EXT[kind].join(', ') : '',
                      mb: kind ? importMaxBytes(kind) / 1024 / 1024 : 0,
                    })}
                  </p>
                </div>
                <div aria-live="polite" className="min-h-5">
                  {fileError ? (
                    <p role="alert" className="m-0 text-ui-body-sm text-danger">
                      {fileError}
                    </p>
                  ) : file ? (
                    <p className="m-0 truncate text-ui-body-sm text-primary">
                      {t('io.import.chosen', { name: file.name, size: fmtBytes(file.size) })}
                    </p>
                  ) : null}
                </div>
                {entry.kind === 'page' && kind && (
                  <Field legend={t('io.import.placement')}>
                    <Radio
                      name="io-place"
                      value="child"
                      checked={placement === 'child'}
                      onChange={() => setPlacement('child')}
                      label={t('io.place.child')}
                    />
                    <Radio
                      name="io-place"
                      value="append"
                      checked={placement === 'append'}
                      disabled={!!file && !canFillPage(kind, file)}
                      onChange={() => setPlacement('append')}
                      label={t('io.place.append')}
                    />
                    <Radio
                      name="io-place"
                      value="replace"
                      checked={placement === 'replace'}
                      disabled={!!file && !canFillPage(kind, file)}
                      onChange={() => setPlacement('replace')}
                      label={t('io.place.replace')}
                      hint={t('io.place.replaceHint')}
                    />
                  </Field>
                )}
              </>
            )}
            {requestError && (
              <p role="alert" className="m-0 text-ui-body-sm text-danger">
                {requestError}
              </p>
            )}
          </div>
        )}

        {phase === 'upload' && (
          <div className="flex flex-col gap-2">
            <ProgressBar value={uploaded * 100} label={t('io.import.uploadProgress')} />
          </div>
        )}

        {phase === 'job' && job && !done && !failed && (
          <div className="flex flex-col gap-2">
            <ProgressBar value={job.progress} label={t('io.import.jobProgress')} />
            <p className="m-0 text-ui-caption text-tertiary">{t('io.backgroundHint')}</p>
          </div>
        )}
        {phase === 'job' && !job && <ProgressBar value={null} label={t('io.import.jobProgress')} />}

        {done && (
          <div className="flex flex-col gap-3">
            {job.report && <ImportReportView report={job.report} />}
          </div>
        )}
        {failed && (
          <div className="flex flex-col gap-1">
            <p className="m-0 text-ui-body-sm text-primary">{jobErrorText(job.error)}</p>
          </div>
        )}
      </Dialog>
      <Dialog
        open={confirmCancel}
        onOpenChange={(o) => !o && setConfirmCancel(false)}
        title={t('io.import.cancelTitle')}
        description={t('io.import.cancelDesc')}
        closeLabel={t('common.close')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmCancel(false)}>
              {t('io.import.keepUploading')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                abort.current?.abort();
                setConfirmCancel(false);
                onClose();
              }}
            >
              {t('io.import.cancelUpload')}
            </Button>
          </>
        }
      />
    </>
  );
}
