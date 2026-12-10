import { AsyncLocalStorage } from 'node:async_hooks';
const storage = new AsyncLocalStorage();
export function runWithRequestContext(ctx, fn) {
    return storage.run(ctx, fn);
}
export function currentRequestContext() {
    return storage.getStore();
}
export function setRequestContext(patch) {
    const ctx = storage.getStore();
    if (ctx)
        Object.assign(ctx, patch);
}
//# sourceMappingURL=request-context.js.map