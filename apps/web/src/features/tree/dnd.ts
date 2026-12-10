import { create } from 'zustand';

// PAGE-04 사이드바 드래그 이동·정렬. 놓일 곳: 위(before)·아래(after) 2px 선, 안쪽(inside) 행 전체 강조(06 §5.2)

export type DropPos = 'before' | 'after' | 'inside';

export interface DragSource {
  pageId: string;
  title: string;
}

export interface DropTarget {
  /** 대상 행 key (pageId 또는 'ts:<id>' | 'private') */
  key: string;
  /** denied: 놓을 수 없음(블록 옮기기 대상 편집 권한 없음) */
  pos: DropPos | 'denied';
}

export const PAGE_MIME = 'application/x-libro-page';

export const useTreeDnd = create<{ source: DragSource | null; target: DropTarget | null }>(() => ({
  source: null,
  target: null,
}));

/** 행 안에서 포인터 높이로 위·안·아래를 고른다 (위 25% before, 아래 25% after, 가운데 inside) */
export function dropPosition(
  rect: { top: number; height: number },
  clientY: number,
  allowSiblings: boolean,
): DropPos {
  if (!allowSiblings) return 'inside';
  const y = (clientY - rect.top) / rect.height;
  if (y < 0.25) return 'before';
  if (y > 0.75) return 'after';
  return 'inside';
}
