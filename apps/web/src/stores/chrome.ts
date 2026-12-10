import { create } from 'zustand';

/** 상단 바 안쪽 자리 (화면이 이동 경로·저장 상태·동작을 portal로 넣는다) */
export const useTopBarSlot = create<{ el: HTMLElement | null }>(() => ({ el: null }));

/** 우측 패널 본문 자리 (페이지 화면이 댓글 목록을 portal로 넣는다) */
export const usePanelSlot = create<{ el: HTMLElement | null }>(() => ({ el: null }));
