import { parentPort } from 'node:worker_threads';
import { TASKS, type TaskName } from './convert-tasks.js';

// M5 보안 M-1: 가져오기 변환 전용 스레드. 메시지 하나 = 작업 하나 (부모가 하나씩 보내고 시간 제한을 건다)

interface Req {
  id: number;
  fn: TaskName;
  args: unknown[];
}

parentPort!.on('message', (m: Req) => {
  void (async () => {
    try {
      const run = TASKS[m.fn] as (...a: unknown[]) => unknown;
      const r = await run(...m.args);
      parentPort!.postMessage({ id: m.id, ok: true, r });
    } catch (e) {
      const err = e as { message?: string; code?: string };
      parentPort!.postMessage({
        id: m.id,
        ok: false,
        e: { message: String(err?.message ?? e), code: err?.code ?? null },
      });
    }
  })();
});
