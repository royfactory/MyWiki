import { AsyncLocalStorage } from 'node:async_hooks';

/** 요청 단위 문맥. 이 안에서 남는 로그에 requestId·userId·workspaceId가 붙는다 */
export interface RequestContext {
  requestId: string;
  ip?: string;
  userId?: string;
  workspaceId?: string;
  /** 요청이 붙여 온 base path 접두사 (서명 URL 만들 때) */
  basePrefix?: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}
export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
export function setRequestContext(patch: Partial<Omit<RequestContext, 'requestId'>>) {
  const ctx = storage.getStore();
  if (ctx) Object.assign(ctx, patch);
}
