import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// PAGE-03 트리 펼침 기억 (사용자별 브라우저). 키: 'ts:<id>' | 'private' | 'shared' | 'fav' | '<pageId>'
interface TreeState {
  expanded: Record<string, true>;
  /** 섹션 접힘 (팀스페이스 섹션 제목 등) */
  collapsedSections: Record<string, true>;
  isExpanded: (key: string) => boolean;
  setExpanded: (key: string, open: boolean) => void;
  expandMany: (keys: string[]) => void;
  toggleSection: (key: string) => void;
}

export const useTreeStore = create<TreeState>()(
  persist(
    (set, get) => ({
      expanded: {},
      collapsedSections: {},
      isExpanded: (key) => !!get().expanded[key],
      setExpanded: (key, open) =>
        set((s) => {
          const expanded = { ...s.expanded };
          if (open) expanded[key] = true;
          else delete expanded[key];
          return { expanded };
        }),
      expandMany: (keys) =>
        set((s) => {
          if (keys.every((k) => s.expanded[k])) return s;
          const expanded = { ...s.expanded };
          for (const k of keys) expanded[k] = true;
          return { expanded };
        }),
      toggleSection: (key) =>
        set((s) => {
          const collapsedSections = { ...s.collapsedSections };
          if (collapsedSections[key]) delete collapsedSections[key];
          else collapsedSections[key] = true;
          return { collapsedSections };
        }),
    }),
    {
      name: 'libro.tree',
      partialize: (s) => ({ expanded: s.expanded, collapsedSections: s.collapsedSections }),
    },
  ),
);

/** 키보드(Shift+F10·메뉴 키)로 연 행 메뉴 (행 key) */
export const useTreeMenu = create<{ openKey: string | null }>(() => ({ openKey: null }));

/** 지금 보고 있는 페이지 (현재 페이지 강조·경로 자동 펼침) */
export const useCurrentPage = create<{
  pageId: string | null;
  ancestors: string[];
  rootKey: string | null;
}>(() => ({
  pageId: null,
  ancestors: [],
  rootKey: null,
}));
