import type { ViewConfig } from '@libro/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { onEphemeral } from '../../realtime/ephemeral';
import { realtimeClient } from '../../realtime/useRealtimeConnection';

// DB 화면 클라이언트 상태: 행 여는 방식(사용자별 기억, DB-06), 임시 보기 설정(편집 미만, DB-05),
// 열린 행(사이드 피크·가운데 모달), 다른 사람이 편집 중인 셀(DB-07 db.cell_focus)

export type OpenMode = 'side' | 'center' | 'full';

/**
 * 사용자별 기억. 서버에 사용자 설정(preferences) API가 아직 없어 이 기기에 둔다 (보고: 계약 부족)
 */
export const useDbPrefs = create<{ openMode: OpenMode; setOpenMode: (m: OpenMode) => void }>()(
  persist(
    (set) => ({
      openMode: 'side',
      setOpenMode: (openMode) => set({ openMode }),
    }),
    { name: 'libro.db' },
  ),
);

/** 편집 미만 권한자(또는 검색)의 임시 보기 설정: viewId → 덮어쓸 설정 (저장 안 됨, 새로 고치면 사라짐) */
export const useViewOverrides = create<{
  byView: Record<string, ViewConfig>;
  set: (viewId: string, patch: Partial<ViewConfig>) => void;
  reset: (viewId: string) => void;
}>((set) => ({
  byView: {},
  set: (viewId, patch) =>
    set((s) => ({ byView: { ...s.byView, [viewId]: { ...(s.byView[viewId] ?? {}), ...patch } } })),
  reset: (viewId) =>
    set((s) => {
      const { [viewId]: _drop, ...rest } = s.byView;
      return { byView: rest };
    }),
}));

/** 열린 행 (사이드 피크·가운데 모달). rowIds = 연 보기의 순서 (이전·다음 행) */
export interface PeekState {
  dbId: string;
  rowId: string;
  rowIds: string[];
  mode: 'side' | 'center';
  /** 연 요소 (닫으면 여기로, H5) */
  opener?: HTMLElement | null;
}
export const usePeek = create<{ peek: PeekState | null }>(() => ({ peek: null }));
/** 열기: 이미 열려 있으면(이전·다음·방식 바꾸기) 처음 연 요소를 그대로 둔다 */
export const openPeek = (p: PeekState) =>
  usePeek.setState((s) => ({
    peek: { ...p, opener: s.peek ? (s.peek.opener ?? null) : (p.opener ?? null) },
  }));
export const closePeek = () => usePeek.setState({ peek: null });

// ── DB-07 편집 중인 셀 (eph db.cell_focus) ─────────────────────

export interface CellFocus {
  userId: string;
  name: string;
  rowId: string;
  propertyId: string;
  at: number;
}
/** 다시 보내지 않으면 이 시간 뒤 지운다 (04 §8.7 5초 TTL — 탭을 닫았거나 연결이 끊김) */
export const FOCUS_TTL_MS = 5_000;
export const FOCUS_RESEND_MS = 2_000;

export const useCellFocus = create<{ byDb: Record<string, Record<string, CellFocus>> }>(() => ({
  byDb: {},
}));

export function applyCellFocus(data: unknown, now = Date.now()) {
  const d = data as {
    dbId?: string;
    userId?: string;
    rowId?: string | null;
    propertyId?: string | null;
    name?: string;
  };
  if (!d?.dbId || !d.userId) return;
  const dbId = d.dbId;
  const userId = d.userId;
  useCellFocus.setState((s) => {
    const cur = { ...(s.byDb[dbId] ?? {}) };
    if (d.rowId && d.propertyId)
      cur[userId] = {
        userId,
        name: typeof d.name === 'string' ? d.name.slice(0, 100) : '',
        rowId: d.rowId,
        propertyId: d.propertyId,
        at: now,
      };
    else delete cur[userId];
    return { byDb: { ...s.byDb, [dbId]: cur } };
  });
}

/** 오래된 표시 지우기 */
export function expireCellFocus(now = Date.now()) {
  const s = useCellFocus.getState();
  let changed = false;
  const byDb: typeof s.byDb = {};
  for (const [db, m] of Object.entries(s.byDb)) {
    const next: Record<string, CellFocus> = {};
    for (const [u, f] of Object.entries(m)) {
      if (now - f.at < FOCUS_TTL_MS) next[u] = f;
      else changed = true;
    }
    byDb[db] = next;
  }
  if (changed) useCellFocus.setState({ byDb });
}

let wired = false;
/** 앱에서 한 번: eph 수신 + 만료 타이머 */
export function wireCellFocus() {
  if (wired) return;
  wired = true;
  onEphemeral((f) => {
    if (f.type === 'db.cell_focus') applyCellFocus(f.data);
  });
  setInterval(() => expireCellFocus(), 1_000);
}

/** 내가 편집을 시작·끝냄 → 같은 DB를 연 사람에게 알린다 */
export function sendCellFocus(dbId: string, focus: { rowId: string; propertyId: string } | null) {
  realtimeClient()?.sendEphemeral(
    'db.cell_focus',
    focus ? { dbId, ...focus } : { dbId, rowId: null, propertyId: null },
  );
}
