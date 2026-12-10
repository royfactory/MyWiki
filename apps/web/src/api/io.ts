import {
  CreateImportUploadResponse,
  ExportDownloadResponse,
  ExportJobDto,
  ExportJobListResponse,
  ImportJobDto,
  ImportJobListResponse,
  IoJobCompletedEventData,
  IoJobProgressEventData,
  type CreateExportInput,
  type ImportKind,
  type ImportTarget,
  type IoJobStatus,
} from '@libro/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { viaBasePath } from '../lib/basePath';
import { api, ApiError } from './client';
import { qk } from './keys';

// IO-01~06 가져오기·내보내기 (04 §8.9). 진행은 job.progress·job.completed 이벤트로 캐시에 반영하고,
// 이벤트를 놓쳐도 끝나지 않은 작업은 짧게 다시 묻는다(멱등: 끝난 작업은 되돌리지 않는다)

export const isTerminal = (s: IoJobStatus) => s === 'done' || s === 'failed' || s === 'canceled';
const POLL_MS = 2500;

/** 원본 업로드: 서명 URL 준비 → 받은 headers 그대로 PUT (진행률 0~1) */
export async function uploadImportSource(
  kind: ImportKind,
  file: File,
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const prep = CreateImportUploadResponse.parse(
    await api('POST', '/imports/uploads', {
      body: { kind, name: file.name, size: file.size },
      ...(signal ? { signal } : {}),
    }),
  );
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', viaBasePath(prep.upload.url));
    for (const [k, v] of Object.entries(prep.upload.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.status, 'UPLOAD_FAILED', 'upload failed'));
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'network error'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
  onProgress(1);
  return prep.uploadId;
}

export async function startImport(
  qc: QueryClient,
  body: { kind: ImportKind; uploadId: string; target: ImportTarget },
) {
  const job = ImportJobDto.parse(await api('POST', '/imports', { body }));
  qc.setQueryData(qk.importJob(job.id), job);
  void qc.invalidateQueries({ queryKey: qk.importJobs });
  return job;
}
export async function retryImport(qc: QueryClient, id: string) {
  const job = ImportJobDto.parse(await api('POST', `/imports/${id}/retry`));
  qc.setQueryData(qk.importJob(job.id), job);
  void qc.invalidateQueries({ queryKey: qk.importJobs });
  return job;
}

export async function startExport(qc: QueryClient, body: CreateExportInput) {
  const job = ExportJobDto.parse(await api('POST', '/exports', { body }));
  qc.setQueryData(qk.exportJob(job.id), job);
  void qc.invalidateQueries({ queryKey: qk.exportJobs });
  return job;
}
export async function retryExport(qc: QueryClient, id: string) {
  const job = ExportJobDto.parse(await api('POST', `/exports/${id}/retry`));
  qc.setQueryData(qk.exportJob(job.id), job);
  void qc.invalidateQueries({ queryKey: qk.exportJobs });
  return job;
}

/** 결과 파일 서명 URL → 브라우저 다운로드(데스크톱 앱도 같은 경로: Electron 기본 다운로드) */
export async function downloadExport(id: string) {
  const d = ExportDownloadResponse.parse(await api('GET', `/exports/${id}/download`));
  const a = document.createElement('a');
  a.href = viaBasePath(d.url);
  a.rel = 'noopener';
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
  return d;
}

const poll = (status: IoJobStatus | undefined) => (status && !isTerminal(status) ? POLL_MS : false);

export const useImportJob = (id: string | null) =>
  useQuery({
    queryKey: qk.importJob(id ?? ''),
    enabled: !!id,
    queryFn: async () => ImportJobDto.parse(await api('GET', `/imports/${id}`)),
    refetchInterval: (q) => poll(q.state.data?.status),
  });
export const useExportJob = (id: string | null) =>
  useQuery({
    queryKey: qk.exportJob(id ?? ''),
    enabled: !!id,
    queryFn: async () => ExportJobDto.parse(await api('GET', `/exports/${id}`)),
    refetchInterval: (q) => poll(q.state.data?.status),
  });

export const useImportJobs = () =>
  useQuery({
    queryKey: qk.importJobs,
    queryFn: async () => ImportJobListResponse.parse(await api('GET', '/imports?limit=30')).items,
    refetchInterval: (q) => (q.state.data?.some((j) => !isTerminal(j.status)) ? POLL_MS : false),
  });
export const useExportJobs = () =>
  useQuery({
    queryKey: qk.exportJobs,
    queryFn: async () => ExportJobListResponse.parse(await api('GET', '/exports?limit=30')).items,
    refetchInterval: (q) => (q.state.data?.some((j) => !isTerminal(j.status)) ? POLL_MS : false),
  });

type AnyJob = ImportJobDto | ExportJobDto;

/** 목록 캐시 안의 같은 작업도 바꾼다 */
function patchLists(
  qc: QueryClient,
  kind: 'io.import' | 'io.export',
  id: string,
  fn: (j: AnyJob) => AnyJob,
) {
  const key = kind === 'io.import' ? qk.importJobs : qk.exportJobs;
  qc.setQueryData<AnyJob[]>(key, (list) => list?.map((j) => (j.id === id ? fn(j) : j)));
}

/**
 * realtime: job.progress·job.completed 중 IO 작업(kind io.import·io.export)을 캐시에 반영.
 * 같은 이벤트를 다시 받아도 결과가 같고, 끝난 작업은 진행 이벤트로 되돌리지 않는다
 */
export function applyIoJobEvent(qc: QueryClient, type: string, data: unknown): boolean {
  const kind = (data as { kind?: string } | null)?.kind;
  if (kind !== 'io.import' && kind !== 'io.export') return false;
  const jobKey = (id: string) => (kind === 'io.import' ? qk.importJob(id) : qk.exportJob(id));
  if (type === 'job.progress') {
    const d = IoJobProgressEventData.safeParse(data);
    if (!d.success) return true;
    const upd = (j: AnyJob): AnyJob =>
      isTerminal(j.status)
        ? j
        : { ...j, progress: Math.max(j.progress, d.data.progress), status: d.data.status };
    qc.setQueryData<AnyJob>(jobKey(d.data.jobId), (j) => (j ? upd(j) : j));
    patchLists(qc, kind, d.data.jobId, upd);
    return true;
  }
  if (type === 'job.completed') {
    const d = IoJobCompletedEventData.safeParse(data);
    if (!d.success) return true;
    qc.setQueryData(jobKey(d.data.jobId), d.data.job);
    patchLists(qc, kind, d.data.jobId, () => d.data.job);
    if (d.data.kind === 'io.import' && d.data.job.status === 'done') {
      // 새 페이지가 트리에 생겼거나 기존 페이지 본문이 바뀌었다
      void qc.invalidateQueries({ queryKey: qk.treeAll });
      const pid = d.data.job.target.pageId;
      if (pid) void qc.invalidateQueries({ queryKey: qk.page(pid) });
    }
    return true;
  }
  return false;
}
