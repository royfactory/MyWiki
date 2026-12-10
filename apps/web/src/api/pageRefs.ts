import { ResolvePagesResponse, type ResolvedPage } from '@libro/shared';
import type { PageRefInfo } from '@libro/editor/react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// 본문·댓글의 페이지 링크·멘션 표시 (LINK-01, M2 보안 M-2): 저장된 label이 아니라 id로 지금 권한에 맞는 제목을 받는다.
// 한 화면에 여러 개가 있으니 같은 틱의 요청을 POST /pages/resolve 한 번으로 묶는다

let queue = new Map<string, Array<(r: ResolvedPage) => void>>();
let scheduled = false;

async function flush() {
  scheduled = false;
  const batch = queue;
  queue = new Map();
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    let items: ResolvedPage[];
    try {
      items = ResolvePagesResponse.parse(
        await api('POST', '/pages/resolve', { body: { ids: chunk } }),
      ).items;
    } catch {
      // 실패하면 "볼 수 없음"으로 두지 않고 다음에 다시 묻는다
      for (const id of chunk) for (const cb of batch.get(id) ?? []) cb(undefined as never);
      continue;
    }
    const by = new Map(items.map((r) => [r.id.toLowerCase(), r]));
    for (const id of chunk) {
      const r = by.get(id) ?? ({ id, state: 'inaccessible' } as const);
      for (const cb of batch.get(id) ?? []) cb(r);
    }
  }
}

export function resolvePage(id: string): Promise<ResolvedPage> {
  const key = id.toLowerCase();
  return new Promise((resolve, reject) => {
    const list = queue.get(key) ?? [];
    list.push((r) => (r ? resolve(r) : reject(new Error('resolve failed'))));
    queue.set(key, list);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => void flush());
    }
  });
}

/** 댓글 REST 응답의 pageRefs를 캐시에 넣어 따로 묻지 않게 한다 */
export function seedPageRefs(qc: QueryClient, refs: Record<string, ResolvedPage> | undefined) {
  for (const [id, r] of Object.entries(refs ?? {}))
    qc.setQueryData(qk.pageRef(id.toLowerCase()), r);
}

export function toRefInfo(r: ResolvedPage | undefined): PageRefInfo | undefined {
  if (!r) return undefined;
  if (r.state === 'inaccessible') return { title: '', emoji: null, missing: true };
  return {
    title: r.title,
    emoji: r.icon?.type === 'emoji' ? r.icon.value : null,
    iconFileId: r.icon?.type === 'file' ? r.icon.fileId : null,
    missing: false,
    trashed: r.state === 'trashed',
  };
}

export function usePageRef(pageId: string | null | undefined): PageRefInfo | undefined {
  const q = useQuery({
    queryKey: qk.pageRef((pageId ?? '').toLowerCase()),
    enabled: !!pageId,
    queryFn: () => resolvePage(pageId!),
    staleTime: 30_000,
  });
  return pageId ? toRefInfo(q.data) : undefined;
}

/** 링크 대상 상태 그대로 (휴지통·복원 가능 여부까지) — 404 화면에서 휴지통 페이지를 가려낼 때 (VER-04) */
export const useResolvedPage = (pageId: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: qk.pageRef((pageId ?? '').toLowerCase()),
    enabled: !!pageId && enabled,
    queryFn: () => resolvePage(pageId!),
    staleTime: 0,
  });
