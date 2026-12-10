import type { InlineAnchorValue } from '@libro/editor/react';
import { create } from 'zustand';

/** 작성 중인 새 스레드 대상 */
export type DraftTarget =
  | { kind: 'inline'; anchor: InlineAnchorValue }
  | { kind: 'block'; blockId: string }
  | { kind: 'page' };

interface CommentsUi {
  pageId: string | null;
  activeThreadId: string | null;
  draft: DraftTarget | null;
  showResolved: boolean;
  open: (pageId: string, threadId: string | null) => void;
  startDraft: (pageId: string, d: DraftTarget) => void;
  clearDraft: () => void;
  setShowResolved: (v: boolean) => void;
}

export const useCommentsUi = create<CommentsUi>((set) => ({
  pageId: null,
  activeThreadId: null,
  draft: null,
  showResolved: false,
  open: (pageId, activeThreadId) => set({ pageId, activeThreadId }),
  startDraft: (pageId, draft) => set({ pageId, draft, activeThreadId: null }),
  clearDraft: () => set({ draft: null }),
  setShowResolved: (showResolved) => set({ showResolved }),
}));
