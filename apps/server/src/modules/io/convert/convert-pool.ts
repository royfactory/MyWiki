import { Worker } from 'node:worker_threads';
import { IoFailure } from '../io-errors.js';
import type { ConvertTasks, TaskName } from './convert-tasks.js';

// M5 보안 M-1: 가져오기 변환(markdown-it·DOM 파싱·mammoth·스키마 변환)을 worker_threads에서 돌려
// worker 이벤트 루프가 막히지 않게 한다. 작업은 하나씩 보내고, 시간을 넘기면 스레드를 끝내고(terminate) IO_TIMEOUT.
// 다음 작업은 새 스레드에서 한다

type Result<N extends TaskName> = Awaited<ReturnType<ConvertTasks[N]>>;

const fromSource = import.meta.url.endsWith('.ts');

export class ConvertPool {
  private worker: Worker | null = null;
  private seq = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private current: {
    id: number;
    worker: Worker;
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  } | null = null;

  private spawn(): Worker {
    const w = new Worker(
      new URL(fromSource ? './convert-worker.ts' : './convert-worker.js', import.meta.url),
      {
        execArgv: fromSource
          ? [
              '--experimental-transform-types',
              '--disable-warning=ExperimentalWarning',
              '--import',
              new URL('./ts-register.mjs', import.meta.url).href,
            ]
          : [],
      },
    );
    w.unref();
    w.on(
      'message',
      (m: {
        id: number;
        ok: boolean;
        r?: unknown;
        e?: { message: string; code: string | null };
      }) => {
        const c = this.current;
        if (!c || c.id !== m.id) return;
        this.current = null;
        if (m.ok) c.resolve(m.r);
        else
          c.reject(
            m.e?.code?.startsWith('IO_')
              ? new IoFailure(m.e.code as never, m.e.message)
              : new Error(m.e?.message ?? 'convert failed'),
          );
      },
    );
    const dead = (err: unknown) => {
      if (this.worker === w) this.worker = null;
      // 끝낸(시간 초과) 스레드의 exit가 다음 작업을 실패시키지 않게, 이 스레드의 작업만
      const c = this.current;
      if (!c || c.worker !== w) return;
      this.current = null;
      c.reject(err instanceof Error ? err : new Error('convert worker exited'));
    };
    w.on('error', dead);
    w.on('exit', (code) => dead(new Error(`convert worker exited (${code})`)));
    return w;
  }

  /** 작업 하나 (앞 작업이 끝난 뒤 시작, timeoutMs를 넘기면 IO_TIMEOUT) */
  run<N extends TaskName>(
    fn: N,
    args: Parameters<ConvertTasks[N]>,
    timeoutMs: number,
  ): Promise<Result<N>> {
    const task = this.chain.then(() => this.dispatch(fn, args, timeoutMs));
    this.chain = task.catch(() => {});
    return task as Promise<Result<N>>;
  }

  private dispatch(fn: TaskName, args: unknown[], timeoutMs: number): Promise<unknown> {
    if (timeoutMs <= 0) return Promise.reject(timeoutFailure());
    this.worker ??= this.spawn();
    const w = this.worker;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.current?.id !== id) return;
        this.current = null;
        this.worker = null;
        void w.terminate();
        reject(timeoutFailure());
      }, timeoutMs);
      this.current = {
        id,
        worker: w,
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      w.postMessage({ id, fn, args });
    });
  }

  async close() {
    const w = this.worker;
    this.worker = null;
    await w?.terminate();
  }
}

const timeoutFailure = () => new IoFailure('IO_TIMEOUT', '변환 시간이 너무 오래 걸려 중단했습니다');

let shared: ConvertPool | null = null;
/** 프로세스당 하나 */
export const convertPool = () => (shared ??= new ConvertPool());
