import { create } from 'zustand';

// 백그라운드 작업 상태 (job.progress·job.completed 이벤트, 본인에게만). 화면은 jobId로 기다린다 (DB-02 변환, DB-08 CSV)
export interface JobState {
  jobId: string;
  kind: string;
  /** 0~100, 모르면 null */
  progress: number | null;
  done: boolean;
  result?: Record<string, unknown>;
}

export const useJobs = create<{ jobs: Record<string, JobState> }>(() => ({ jobs: {} }));

export function trackJob(jobId: string, kind: string) {
  useJobs.setState((s) =>
    s.jobs[jobId]
      ? s
      : { jobs: { ...s.jobs, [jobId]: { jobId, kind, progress: null, done: false } } },
  );
}

/** 이벤트 반영 (같은 이벤트를 두 번 받아도 같다, 끝난 작업은 진행률로 되돌리지 않는다) */
export function applyJobEvent(type: 'job.progress' | 'job.completed', data: unknown) {
  const d = data as { jobId?: string; kind?: string; progress?: number; result?: unknown };
  if (!d?.jobId) return;
  useJobs.setState((s) => {
    const prev = s.jobs[d.jobId!] ?? {
      jobId: d.jobId!,
      kind: d.kind ?? '',
      progress: null,
      done: false,
    };
    if (prev.done) return s;
    const next: JobState =
      type === 'job.completed'
        ? {
            ...prev,
            done: true,
            progress: 100,
            ...(d.result && typeof d.result === 'object'
              ? { result: d.result as Record<string, unknown> }
              : {}),
          }
        : { ...prev, progress: typeof d.progress === 'number' ? d.progress : prev.progress };
    return { jobs: { ...s.jobs, [d.jobId!]: next } };
  });
}
