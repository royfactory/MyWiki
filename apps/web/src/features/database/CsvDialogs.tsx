import {
  DB_LIMITS,
  type CsvImportBody,
  type CsvPreviewResponse,
  type DatabaseDto,
  type DbPropertyType,
  type PageLocation,
} from '@libro/shared';
import { Button, Dialog, Select, Spinner, useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { importCsvAppend, importCsvNew, uploadCsv } from '../../api/databases';
import { qk } from '../../api/keys';
import { errorText, t } from '../../i18n';
import { trackJob, useJobs } from '../../lib/jobs';
import { isReadonlyType, typeLabel } from './format';

// DB-08 CSV 가져오기: 업로드 → (새 DB) 열·타입 미리보기·수정 / (기존 DB) 열 매핑 → 확인.
// 1만 행이 넘으면 서버 작업 → 진행률(job.progress, 없으면 진행 중 표시)과 완료(job.completed)를 기다린다

type ImportType = CsvImportBody['columns'][number]['type'];
const IMPORT_TYPES: ImportType[] = [
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'checkbox',
  'url',
];

type Target = { mode: 'new'; location: PageLocation } | { mode: 'append'; db: DatabaseDto };

export function CsvImportDialog({
  open = true,
  target,
  onClose,
}: {
  open?: boolean;
  target: Target;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const fileId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<'pick' | 'uploading' | 'preview' | 'importing' | 'job'>('pick');
  const [preview, setPreview] = useState<CsvPreviewResponse | null>(null);
  const [fileName, setFileName] = useState('');
  const [titleIndex, setTitleIndex] = useState(0);
  const [cols, setCols] = useState<
    { index: number; name: string; type: ImportType; skip: boolean }[]
  >([]);
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJobs((s) => (jobId ? s.jobs[jobId] : undefined));

  const fail = (e: unknown) => {
    setError(errorText(e));
    setStep(preview ? 'preview' : 'pick');
  };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > DB_LIMITS.csvMaxBytes) {
      setError(t('db.csvTooLarge'));
      return;
    }
    setError(null);
    setFileName(file.name.replace(/\.csv$/i, ''));
    setStep('uploading');
    try {
      const p = await uploadCsv(file);
      setPreview(p);
      setCols(
        p.columns.map((c) => ({
          index: c.index,
          name: c.name,
          type: (IMPORT_TYPES as string[]).includes(c.type) ? (c.type as ImportType) : 'text',
          skip: false,
        })),
      );
      if (target.mode === 'append') {
        // 이름이 같은 속성에 먼저 맞춘다
        const m: Record<number, string> = {};
        for (const c of p.columns) {
          const prop = target.db.properties.find(
            (x) =>
              x.name.trim().toLowerCase() === c.name.trim().toLowerCase() &&
              !isReadonlyType(x.type),
          );
          if (prop) m[c.index] = prop.id;
        }
        setMapping(m);
      }
      setStep('preview');
    } catch (e) {
      fail(e);
    }
  };

  const finishNew = (databaseId: string) => {
    void qc.invalidateQueries({ queryKey: qk.treeAll });
    toast.show({ message: t('db.csvImported') });
    onClose();
    nav(`/p/${databaseId}`);
  };
  const finishAppend = (rows?: number) => {
    if (target.mode !== 'append') return;
    void qc.invalidateQueries({ queryKey: qk.dbRowsOf(target.db.id) });
    void qc.invalidateQueries({ queryKey: qk.database(target.db.id) });
    toast.show({
      message: rows !== undefined ? t('db.csvAppended', { count: rows }) : t('db.csvImported'),
    });
    onClose();
  };

  // 작업 완료 (job.completed) — 완료 처리는 한 번만 (함수는 매번 새로 만들어지므로 ref로)
  const onJobDone = useRef<(r: Record<string, unknown>) => void>(() => {});
  onJobDone.current = (r) => {
    if (typeof r.error === 'string') {
      setError(t('db.csvFailed'));
      setStep('preview');
      setJobId(null);
      return;
    }
    if (target.mode === 'new' && typeof r.databaseId === 'string') finishNew(r.databaseId);
    else if (target.mode === 'new') {
      toast.show({ message: t('db.csvImported') });
      void qc.invalidateQueries({ queryKey: qk.treeAll });
      onClose();
    } else finishAppend(typeof r.rows === 'number' ? r.rows : undefined);
  };
  const jobDone = !!job?.done;
  const jobResult = job?.result;
  useEffect(() => {
    if (jobDone) onJobDone.current(jobResult ?? {});
  }, [jobDone, jobResult]);

  const run = async () => {
    if (!preview) return;
    setError(null);
    setStep('importing');
    try {
      const res =
        target.mode === 'new'
          ? await importCsvNew({
              ...target.location,
              uploadId: preview.uploadId,
              title: fileName.slice(0, 200) || t('db.untitledDb'),
              titleIndex,
              columns: cols
                .filter((c) => !c.skip && c.index !== titleIndex)
                .map((c) => ({
                  index: c.index,
                  name: c.name.trim() || `${c.index + 1}`,
                  type: c.type,
                })),
            })
          : await importCsvAppend(target.db.id, {
              uploadId: preview.uploadId,
              mapping: preview.columns.map((c) => ({
                index: c.index,
                propertyId: mapping[c.index] ?? null,
              })),
            });
      if (res.mode === 'job') {
        trackJob(res.jobId, 'db.import_csv');
        setJobId(res.jobId);
        setStep('job');
      } else if (target.mode === 'new') finishNew(res.databaseId);
      else finishAppend(res.rows);
    } catch (e) {
      fail(e);
    }
  };

  const busy = step === 'uploading' || step === 'importing';
  return (
    <Dialog
      open={open}
      // 작업 중에 닫아도(X·Esc) 백그라운드에서 계속된다 (끝나면 알림)
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={
        target.mode === 'new'
          ? t('db.csvImportNew')
          : t('db.csvImportAppend', { name: target.db.title || t('db.untitledDb') })
      }
      description={t('db.csvHint')}
      closeLabel={t('common.close')}
      footer={
        step === 'job' ? (
          <Button onClick={onClose}>{t('db.csvBackground')}</Button>
        ) : (
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={step !== 'preview' && !busy}
              onClick={() => void run()}
            >
              {t('db.csvImport')}
            </Button>
          </>
        )
      }
    >
      {error && (
        <p role="alert" className="mb-3 text-ui-body text-danger">
          {error}
        </p>
      )}
      {(step === 'pick' || step === 'uploading') && (
        <div className="flex flex-col items-start gap-2">
          <label htmlFor={fileId} className="text-ui-body-sm font-semibold">
            {t('db.csvFile')}
          </label>
          <input
            id={fileId}
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            disabled={step === 'uploading'}
            onChange={(e) => void pick(e.target.files?.[0])}
            className="text-ui-body file:mr-3 file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-canvas file:px-3 file:text-ui-body file:text-primary"
          />
          {step === 'uploading' && (
            <p role="status" className="flex items-center gap-2 text-ui-body text-secondary">
              <Spinner size={14} />
              {t('db.csvUploading')}
            </p>
          )}
          {step === 'pick' && (
            <p className="flex items-center gap-1.5 text-ui-caption text-tertiary">
              <Upload size={12} aria-hidden />
              {t('db.csvLimits')}
            </p>
          )}
        </div>
      )}
      {(step === 'preview' || step === 'importing') && preview && (
        <div className="flex flex-col gap-3">
          <p className="text-ui-body text-secondary">
            {t('db.csvRows', { count: preview.rowCount })}
            {preview.rowCount > DB_LIMITS.csvSyncRowsMax && ` · ${t('db.csvWillBackground')}`}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-ui-body">
              <thead>
                <tr className="border-b border-line text-left text-ui-caption text-secondary">
                  <th scope="col" className="py-1.5 pr-2 font-semibold">
                    {t('db.csvColumn')}
                  </th>
                  <th scope="col" className="py-1.5 pr-2 font-semibold">
                    {target.mode === 'new' ? t('db.propertyType') : t('db.csvMapTo')}
                  </th>
                  <th scope="col" className="py-1.5 font-semibold">
                    {t('db.csvSamples')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {preview.columns.map((c) => {
                  const col = cols.find((x) => x.index === c.index)!;
                  return (
                    <tr key={c.index} className="border-b border-line align-top">
                      <td className="py-1.5 pr-2">
                        {target.mode === 'new' ? (
                          <input
                            aria-label={t('db.csvColumnName', { n: c.index + 1 })}
                            value={col.name}
                            maxLength={100}
                            onChange={(e) =>
                              setCols((cs) =>
                                cs.map((x) =>
                                  x.index === c.index ? { ...x, name: e.target.value } : x,
                                ),
                              )
                            }
                            className="h-8 w-full min-w-30 rounded-sm border border-line-strong bg-canvas px-2 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus"
                          />
                        ) : (
                          <span className="font-medium">{c.name}</span>
                        )}
                      </td>
                      <td className="py-1.5 pr-2">
                        {target.mode === 'new' ? (
                          <div className="flex flex-col gap-1">
                            <label className="flex items-center gap-1.5 text-ui-caption text-secondary">
                              <input
                                type="radio"
                                name="csv-title"
                                aria-label={t('db.csvTitleColumnNamed', { name: col.name })}
                                checked={titleIndex === c.index}
                                onChange={() => setTitleIndex(c.index)}
                              />
                              {t('db.csvTitleColumn')}
                            </label>
                            {titleIndex !== c.index && (
                              <Select
                                label={t('db.csvColumnType', { name: col.name })}
                                hideLabel
                                value={col.skip ? '__skip' : col.type}
                                options={[
                                  ...IMPORT_TYPES.map((x) => ({
                                    value: x,
                                    label: typeLabel(x as DbPropertyType),
                                  })),
                                  { value: '__skip', label: t('db.csvSkip') },
                                ]}
                                onChange={(e) =>
                                  setCols((cs) =>
                                    cs.map((x) =>
                                      x.index === c.index
                                        ? e.target.value === '__skip'
                                          ? { ...x, skip: true }
                                          : {
                                              ...x,
                                              skip: false,
                                              type: e.target.value as ImportType,
                                            }
                                        : x,
                                    ),
                                  )
                                }
                              />
                            )}
                          </div>
                        ) : (
                          <Select
                            label={t('db.csvMapColumn', { name: c.name })}
                            hideLabel
                            value={mapping[c.index] ?? ''}
                            options={[
                              { value: '', label: t('db.csvSkip') },
                              ...target.db.properties
                                .filter((p) => !isReadonlyType(p.type))
                                .map((p) => ({
                                  value: p.id,
                                  label: `${p.name} · ${typeLabel(p.type)}`,
                                })),
                            ]}
                            onChange={(e) =>
                              setMapping((m) => {
                                const n = { ...m };
                                if (e.target.value) n[c.index] = e.target.value;
                                else delete n[c.index];
                                return n;
                              })
                            }
                          />
                        )}
                      </td>
                      <td className="py-1.5 text-ui-caption text-tertiary">
                        <span className="line-clamp-2">{c.samples.join(' · ')}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {step === 'job' && (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-ui-body text-secondary">{t('db.csvJobRunning')}</p>
          <div
            role="progressbar"
            aria-label={t('db.csvProgress')}
            aria-valuemin={0}
            aria-valuemax={100}
            {...(job?.progress !== null && job?.progress !== undefined
              ? { 'aria-valuenow': job.progress }
              : {})}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={
                job?.progress === null || job?.progress === undefined
                  ? 'h-full w-1/3 animate-pulse rounded-full bg-action-primary'
                  : 'h-full rounded-full bg-action-primary transition-all'
              }
              style={
                job?.progress !== null && job?.progress !== undefined
                  ? { width: `${job.progress}%` }
                  : undefined
              }
            />
          </div>
          <p className="text-ui-caption text-tertiary">{t('db.csvJobHint')}</p>
        </div>
      )}
    </Dialog>
  );
}
