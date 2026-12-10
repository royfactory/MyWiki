// UX-08 · 04 §11.2: 서버는 base path가 붙은 경로(/code/ports/5280/api/v1/…)와 안 붙은 경로(/api/v1/…)를 모두 받는다.
// 앞단 프록시가 접두사를 떼는지와 무관하게 동작해야 한다.
/** 접두사(`/a/b/`)를 떼어 낸 경로와 뗀 접두사. 없으면 prefix=null */
export function stripBasePath(path, prefixes) {
    for (const p of prefixes) {
        const bare = p.slice(0, -1); // '/code/ports/5280'
        if (path === bare || path.startsWith(p))
            return { path: `/${path.slice(p.length)}`, prefix: p };
    }
    return { path, prefix: null };
}
/** 쿼리를 보존하며 URL 앞의 base path를 뗀다 (Fastify rewriteUrl용) */
export function rewriteUrl(url, prefixes) {
    const q = url.indexOf('?');
    const path = q === -1 ? url : url.slice(0, q);
    const rest = q === -1 ? '' : url.slice(q);
    return stripBasePath(path, prefixes).path + rest;
}
//# sourceMappingURL=base-path.js.map