import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// 클라이언트 상태(06 §4.1): 사이드바 폭(200~420, 기억)·접힘, 우측 패널
export const SIDEBAR_DEFAULT = 260;
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 420;
export const clampSidebar = (w: number) =>
  Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));

export type RightPanel = 'info' | 'comments' | 'versions' | null;

interface UiState {
  sidebarWidth: number;
  /** 넓은 화면(1024px 이상)에서 접었는가 */
  sidebarCollapsed: boolean;
  /** 좁은 화면(1023px 이하)에서 오버레이로 열었는가 (기억하지 않음) */
  sidebarOverlayOpen: boolean;
  rightPanel: RightPanel;
  setSidebarWidth: (w: number) => void;
  toggleSidebar: (wide: boolean) => void;
  setOverlayOpen: (open: boolean) => void;
  setRightPanel: (p: RightPanel) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarWidth: SIDEBAR_DEFAULT,
      sidebarCollapsed: false,
      sidebarOverlayOpen: false,
      rightPanel: null,
      setSidebarWidth: (w) => set({ sidebarWidth: clampSidebar(w) }),
      toggleSidebar: (wide) =>
        wide
          ? set({ sidebarCollapsed: !get().sidebarCollapsed })
          : set({ sidebarOverlayOpen: !get().sidebarOverlayOpen }),
      setOverlayOpen: (open) => set({ sidebarOverlayOpen: open }),
      setRightPanel: (rightPanel) => set({ rightPanel }),
    }),
    {
      name: 'libro.ui',
      partialize: (s) => ({ sidebarWidth: s.sidebarWidth, sidebarCollapsed: s.sidebarCollapsed }),
    },
  ),
);
