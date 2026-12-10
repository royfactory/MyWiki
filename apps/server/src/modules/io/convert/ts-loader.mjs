// 소스(.ts)로 돌 때(vitest)만 쓰는 worker_threads 로더: `./x.js` 가 없으면 `./x.ts` (빌드된 dist에서는 쓰지 않는다)
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (/^\.{1,2}\//.test(specifier) && specifier.endsWith('.js'))
      return next(`${specifier.slice(0, -3)}.ts`, context);
    throw err;
  }
}
