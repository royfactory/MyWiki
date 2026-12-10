import { create } from 'zustand';

/**
 * BLK-06 편집기 블록을 사이드바의 다른 페이지로 끌어 옮기기.
 * active: 지금 블록을 끌고 있다 · targets: 대상 페이지별 편집 가능 여부(드롭 가능 표시)
 */
export const useBlockDrag = create<{
  active: { sourcePageId: string; blockIds: string[] } | null;
  targets: Record<string, 'loading' | 'ok' | 'denied'>;
}>(() => ({ active: null, targets: {} }));

/** 열려 있는 문서: 블록 옮기기 직전에 저장 완료를 기다린다(서버는 저장된 본문에서 블록을 찾는다) */
export const useActiveDoc = create<{
  pageId: string | null;
  waitSaved: (() => Promise<void>) | null;
}>(() => ({
  pageId: null,
  waitSaved: null,
}));
