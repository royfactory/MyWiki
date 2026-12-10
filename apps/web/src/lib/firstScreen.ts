import type { QueryClient } from '@tanstack/react-query';
import { PageDto } from '@libro/shared';
import { takeBoot } from '../api/client';
import { fetchPage } from '../api/pages';
import { isKnownDatabase, prefetchDatabase } from '../api/databases';
import { qk } from '../api/keys';
import type * as PageViewNs from '../features/pages/PageView';
import { stripBase } from './basePath';

// NFR-01·05 새로 고침 첫 화면 (QA3: 첫 블록 p95 2.25초).
// - 페이지 화면 청크(편집기 포함, 큰 청크)는 앱을 불러오자마자 받기 시작한다. 라우터가 lazy로 처음 만나면 Suspense가
//   걸리고, React는 fallback을 보인 뒤 최소 300ms가 지나야 내용을 보인다(그 사이 네트워크 없는 공백)
// - /p/:id로 들어왔으면 refresh 직후 GET /pages/:id(·알려진 DB면 DB·첫 쪽)를 bootstrap과 동시에 받는다

const PAGE_PATH = /^\/p\/([0-9a-f-]{36})(?:$|[/?#])/i;

type PageViewModule = typeof PageViewNs;
let pageViewModule: PageViewModule | null = null;
let pageViewPromise: Promise<PageViewModule> | null = null;

/** 페이지 화면 청크. 한 번만 받는다 */
export function loadPageView(): Promise<PageViewModule> {
  pageViewPromise ??= import('../features/pages/PageView').then((m) => (pageViewModule = m));
  return pageViewPromise;
}
/** 이미 받았으면 바로 (Suspense 없이 그린다) */
export const loadedPageView = () => pageViewModule;

/** 지금 주소가 페이지면 그 id */
export function pageIdFromLocation(pathname = location.pathname): string | null {
  return PAGE_PATH.exec(stripBase(pathname))?.[1]?.toLowerCase() ?? null;
}

/** 앱 시작 때 한 번: 청크를 받기 시작하고, 로그인이 확인되면(onAuthed) 첫 페이지 데이터를 미리 받는다 */
export function startFirstScreen(qc: QueryClient, authed: Promise<unknown>) {
  const pageId = pageIdFromLocation();
  if (!pageId) {
    // 다른 화면으로 들어왔어도 한가할 때 받아 둔다 → 처음 페이지를 열 때 Suspense 공백이 없다
    void authed.then((s) => s && whenIdle(() => void loadPageView().catch(() => {})));
    return;
  }
  void authed.then((s) => {
    if (!s) return;
    // 큰 청크 평가(수십 ms)는 첫 요청들(bootstrap·페이지)을 보낸 다음 태스크로
    setTimeout(() => void loadPageView().catch(() => {}), 0);
    if (isKnownDatabase(pageId)) void prefetchDatabase(qc, pageId);
    // boot-fetch.js가 이미 받았으면 그것을, 아니면(실패·권한 없음 등) 평소처럼
    const boot = takeBoot('page');
    const first = async () => {
      const b = await boot?.catch(() => null);
      if (b && b.id === pageId) {
        const parsed = PageDto.safeParse(b.body);
        if (parsed.success) return parsed.data;
      }
      return fetchPage(pageId);
    };
    void qc
      .prefetchQuery({ queryKey: qk.page(pageId), queryFn: first, staleTime: 30_000 })
      .then(() => {
        const p = qc.getQueryData<{ kind?: string }>(qk.page(pageId));
        if (p?.kind === 'database') void prefetchDatabase(qc, pageId);
      });
  });
}

/** 브라우저가 한가할 때 (없으면 잠시 뒤) */
export function whenIdle(fn: () => void, timeout = 1_500): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 200);
}
