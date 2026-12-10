import { create } from 'zustand';

/** 공유 대화상자를 연 대상 (어디서든 연다: 페이지 메뉴·멘션 안내·사이드바) */
export interface SharePreset {
  type: 'user' | 'group';
  id: string;
  name: string;
}

export const useShare = create<{ pageId: string | null; preset: SharePreset | null }>(() => ({
  pageId: null,
  preset: null,
}));

export const openShare = (pageId: string, preset: SharePreset | null = null) =>
  useShare.setState({ pageId, preset });
export const closeShare = () => useShare.setState({ pageId: null, preset: null });
