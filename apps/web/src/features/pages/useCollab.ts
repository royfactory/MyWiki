import {
  COLLAB_AUTH_FAILURE,
  COLLAB_CLOSE,
  CollabStatusMessage,
  CollabTicketResponse,
  collabDocumentName,
  YDOC_FIELDS,
} from '@libro/shared';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { toMarkdown, yDocToJson } from '@libro/editor';
import { collabColorIndex } from '@libro/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { api, ApiError } from '../../api/client';
import { wsUrl } from '../../lib/basePath';
import { idbName, PENDING_PREFIX, registerLocalDoc } from '../../lib/localDocs';
import { onNetworkChange } from '../../lib/network';

// COL-01·03·06·07 공동 편집 연결 (04 §6.1, §6.6, §8.2)
// - 티켓은 1회용 → provider token을 함수로(재연결마다 새 티켓)
// - y-indexeddb로 로컬 보관: 오프라인에서도 편집, 다시 연결되면 Yjs가 차이만 병합
// - 연결 직후 connected{readOnly}: 읽기 전용인데 오프라인 변경이 남아 있으면 병합하지 않고 "내용 복사" 안내
// - 24시간 넘은 로컬 변경은 병합하지 않는다(복사본만 보여 주고 지운다)
// - 인증 실패: forbidden → 접근 불가(로컬 내용 복사 안내), unauthorized → 새 티켓으로 다시, too-many-connections → 안내
// - 프레즌스(COL-02): awareness의 user {id, name}

export type CollabStatus = 'connecting' | 'connected' | 'disconnected';

export type DismissKey = 'unmerged' | 'expiredLocal' | 'large' | 'tooManyConnections' | 'restored';

export interface Peer {
  clientId: number;
  id: string;
  name: string;
  /** 같은 사용자의 다른 탭·기기 (M2 검토 L2) */
  otherTab?: boolean;
}

export interface CollabState {
  status: CollabStatus;
  /** COL-03 브라우저가 오프라인(offline 이벤트). 다시 시도하느라 connecting이어도 오프라인으로 보인다 */
  offline: boolean;
  /** 서버와 처음 동기화가 끝났다 */
  synced: boolean;
  /** 로컬(IndexedDB)에서 문서를 불러왔다 */
  localReady: boolean;
  /** 서버에 아직 확인받지 못한 변경 수 */
  unsynced: number;
  /** COL-07 권한 변경으로 읽기 전용 */
  readOnly: boolean;
  /** 보기 권한도 잃었다(4403·forbidden) → 접근 불가 화면 */
  forbidden: boolean;
  /** COL-06 경고 구간(5MB) */
  large: boolean;
  /** COL-06 상한 초과 */
  tooLarge: boolean;
  /** 사용자당 연결 수 초과 */
  tooManyConnections: boolean;
  /** 병합하지 못한 로컬 변경(읽기 전용 전환·권한 상실) — 복사용 Markdown */
  unmerged: string | null;
  /** 24시간이 넘어 버린 로컬 변경 — 복사용 Markdown */
  expiredLocal: string | null;
  /** 지금 이 페이지를 보고 있는 다른 사람 */
  peers: Peer[];
  /** VER-02 누군가 이전 버전으로 복원했다 (상태 메시지 restored) */
  restored: {
    versionId: string | null;
    actorId: string;
    /** 서버가 주면 (M3 검토 L4) 버전 목록을 불러오지 않아도 시각·이름을 쓴다 */
    versionCreatedAt?: string | null;
    actorName?: string;
  } | null;
}

export interface CollabHandle {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  /**
   * 내 변경이 서버 DB에 저장될 때까지 기다린다('saved' 상태 메시지). 블록 옮기기처럼 서버가 저장된 본문을 읽는
   * 동작 직전에 쓴다(BLK-06). 시간이 넘으면(기본 12초) 그냥 끝낸다
   */
  waitSaved: (timeoutMs?: number) => Promise<void>;
}

export { clearLocalDocs } from '../../lib/localDocs';

/** COL-03 이 시간보다 오래된 로컬 변경은 병합하지 않는다 */
export const LOCAL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;
const pendingKey = (pageId: string) => `${PENDING_PREFIX}${pageId}`;
const readPending = (pageId: string) => {
  try {
    const v = Number(localStorage.getItem(pendingKey(pageId)));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};
const writePending = (pageId: string, ts: number | null) => {
  try {
    if (ts) localStorage.setItem(pendingKey(pageId), String(ts));
    else localStorage.removeItem(pendingKey(pageId));
  } catch {
    // 기억하지 못하면 24시간 규칙만 빠진다
  }
};

const snapshot = (doc: Y.Doc): string | null => {
  try {
    const md = toMarkdown(yDocToJson(doc)).trim();
    return md || null;
  } catch {
    return null;
  }
};

/**
 * COL-03 볼 권한까지 잃어 페이지 화면이 내려가도(접근 불가 화면) 이 기기에만 있던 변경을 복사할 수 있게
 * 남겨 둔 Markdown (페이지별, 이 탭에서만)
 */
const lostCopies = new Map<string, string>();

/**
 * 접근 불가가 된 페이지에 이 기기의 보류 변경이 있으면 복사용 Markdown을 돌려준다(읽은 뒤 로컬 보관은 지운다).
 * 페이지 화면이 먼저 알았으면(forbid) 그 복사본, 아니면 IndexedDB의 로컬 문서에서. 없으면 null, 읽는 중 undefined
 */
export function useLostLocalCopy(
  pageId: string,
  userId: string | undefined,
  enabled: boolean,
): string | null | undefined {
  const [copy, setCopy] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const known = lostCopies.get(pageId);
    if (known !== undefined) {
      setCopy(known);
      return;
    }
    if (!userId || !readPending(pageId)) {
      setCopy(null);
      return;
    }
    let alive = true;
    const doc = new Y.Doc();
    const local = new IndexeddbPersistence(idbName(userId, pageId), doc);
    void local.whenSynced
      .then(async () => {
        const md = snapshot(doc) ?? '';
        lostCopies.set(pageId, md);
        if (alive) setCopy(md);
        writePending(pageId, null);
        await local.clearData();
      })
      .catch(() => alive && setCopy(null))
      .finally(() => doc.destroy());
    return () => {
      alive = false;
    };
  }, [pageId, userId, enabled]);
  return enabled ? copy : null;
}

const INITIAL: CollabState = {
  status: 'connecting',
  offline: false,
  synced: false,
  localReady: false,
  unsynced: 0,
  readOnly: false,
  forbidden: false,
  large: false,
  tooLarge: false,
  tooManyConnections: false,
  unmerged: null,
  expiredLocal: null,
  peers: [],
  restored: null,
};

export function useCollab(
  pageId: string,
  user: { id: string; name: string } | null,
  enabled: boolean,
) {
  const [handle, setHandle] = useState<CollabHandle | null>(null);
  const [state, setState] = useState<CollabState>(INITIAL);
  const [epoch, setEpoch] = useState(0);
  // QA6 COL-03: 로컬 보관을 버리고 다시 열 때(epoch+1) 넘겨줄 상태 — 오프라인 글 복사본(unmerged)이 초기화로 지워지지 않게
  const carry = useRef<Partial<CollabState>>({});

  useEffect(() => {
    if (!enabled || !user) return;
    const carried = carry.current;
    carry.current = {};
    setState({
      ...INITIAL,
      offline: typeof navigator !== 'undefined' && navigator.onLine === false,
      ...carried,
    });
    let alive = true;
    let cleanup: (() => void) | null = null;
    const set = (p: Partial<CollabState>) => alive && setState((s) => ({ ...s, ...p }));
    const name = idbName(user.id, pageId);

    const start = () => {
      if (!alive) return;
      const doc = new Y.Doc();
      registerLocalDoc(name);
      const local = new IndexeddbPersistence(name, doc);
      void local.whenSynced.then(() => set({ localReady: true }));
      let dirty = false;
      let retries = 0;
      const waiters = new Set<() => void>();
      const markSaved = () => {
        dirty = false;
        writePending(pageId, null);
        for (const w of waiters) w();
        waiters.clear();
      };
      // 병합하면 안 되는 로컬 변경: 복사본을 남기고 로컬 보관을 지운 뒤 서버 문서로 다시 연다
      const dropLocal = (why: 'unmerged') => {
        // 본문 글자가 없어도(제목만 바뀜 등) 안내는 보인다 → 빈 문자열
        const md = snapshot(doc) ?? '';
        set({ [why]: md } as Partial<CollabState>);
        writePending(pageId, null);
        void local.clearData().then(() => {
          if (!alive) return;
          carry.current = { ...carry.current, [why]: md };
          setEpoch((n) => n + 1);
        });
      };
      // 볼 수 없게 됐다: 이 기기에만 있던 변경은 복사본으로 보여 주고 로컬 보관을 지운다
      const forbid = () => {
        const copy = dirty || readPending(pageId) ? (snapshot(doc) ?? '') : null;
        if (copy !== null) lostCopies.set(pageId, copy);
        set({ forbidden: true, unmerged: copy });
        writePending(pageId, null);
        void local.clearData();
      };
      const provider = new HocuspocusProvider({
        url: wsUrl('collab'),
        name: collabDocumentName(pageId),
        document: doc,
        token: async () => {
          let raw: unknown;
          try {
            raw = await api('POST', '/collab/tickets', { body: { pageId } });
          } catch (e) {
            // M2 보안 L-3: 티켓 단계의 404·403도 forbidden과 같게 (복사 안내 + 로컬 삭제)
            if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
              forbid();
              provider.disconnect();
            }
            throw e;
          }
          const res = CollabTicketResponse.parse(raw);
          set({ readOnly: res.readOnly });
          return res.ticket;
        },
        onStatus: ({ status }) => set({ status: status as CollabStatus }),
        onSynced: ({ state: synced }) => {
          if (synced) {
            retries = 0;
            set({ synced: true });
          }
        },
        onUnsyncedChanges: ({ number }) => set({ unsynced: number }),
        onAuthenticationFailed: ({ reason }) => {
          if (reason === COLLAB_AUTH_FAILURE.forbidden) forbid();
          else if (reason === COLLAB_AUTH_FAILURE.tooManyConnections)
            set({ tooManyConnections: true });
          else if (retries < 3) {
            // unauthorized: 티켓 만료 등 → 새 티켓으로 다시 (세션이 끝났으면 api가 refresh 후 로그아웃)
            retries += 1;
            setTimeout(() => {
              if (!alive) return;
              provider.disconnect();
              void provider.connect();
            }, 1000 * retries);
          }
        },
        onStateless: ({ payload }) => {
          let msg;
          try {
            msg = CollabStatusMessage.parse(JSON.parse(payload));
          } catch {
            return;
          }
          if (msg.type === 'perm') set({ readOnly: msg.readOnly });
          // QA2 C2: 재평가 결과 볼 수 없음 → 서버가 곧 4403으로 닫는다 (코드가 안 와도 같은 처리)
          else if (msg.type === 'forbidden') forbid();
          else if (msg.type === 'connected') {
            set({ readOnly: msg.readOnly });
            if (msg.readOnly && (dirty || readPending(pageId))) dropLocal('unmerged');
          } else if (msg.type === 'doc.large') set({ large: true });
          else if (msg.type === 'doc.too_large') set({ tooLarge: true, large: true });
          else if (msg.type === 'saved') markSaved();
          else if (msg.type === 'restored')
            set({
              restored: {
                versionId: msg.versionId,
                actorId: msg.actorId,
                versionCreatedAt: msg.versionCreatedAt ?? null,
                ...(msg.actorName ? { actorName: msg.actorName } : {}),
              },
            });
        },
        onClose: ({ event }) => {
          if (event.code === COLLAB_CLOSE.forbidden) forbid();
          if (event.code === COLLAB_CLOSE.tooLarge) set({ tooLarge: true });
          if (event.code === COLLAB_CLOSE.readOnlyViolation && dirty) dropLocal('unmerged');
        },
      });
      // COL-03 브라우저 offline이면 heartbeat(30초)를 기다리지 않고 바로 끊긴 것으로 본다 → "오프라인 — 변경 N개 대기".
      // 라이브러리의 강제 종료(메시지 시간 초과)와 같은 방식으로 close를 내면 소켓 정리·상태 갱신·재연결 예약이 한 번에 된다.
      // online이면 재시도 대기(백오프)를 버리고 바로 다시 연결한다
      const wsp = provider.configuration.websocketProvider;
      const offNetwork = onNetworkChange((online) => {
        if (!alive) return;
        set({ offline: !online });
        if (!online) {
          if (wsp.status === 'disconnected') return;
          (wsp as unknown as { emit: (e: string, p: unknown) => void }).emit('close', {
            event: { code: 4000, reason: 'offline' },
          });
        } else if (wsp.status !== 'connected' && wsp.shouldConnect) void wsp.connect();
      });
      const awareness = provider.awareness;
      awareness?.setLocalStateField('user', {
        id: user.id,
        name: user.name,
        color: `var(--collab-${collabColorIndex(user.id)})`,
      });
      const onAwareness = () => {
        if (!awareness) return;
        const seen = new Map<string, Peer>();
        awareness.getStates().forEach((st, clientId) => {
          if (clientId === awareness.clientID) return;
          const u = (st as { user?: { id?: unknown; name?: unknown } }).user;
          if (!u || typeof u.name !== 'string') return;
          const id = typeof u.id === 'string' ? u.id : `client-${clientId}`;
          if (id === user.id) {
            // 나의 다른 탭: 한 번만 따로 보여 준다
            if (!seen.has('self')) seen.set('self', { clientId, id, name: u.name, otherTab: true });
            return;
          }
          if (seen.has(id)) return;
          seen.set(id, { clientId, id, name: u.name });
        });
        set({ peers: [...seen.values()] });
      };
      awareness?.on('change', onAwareness);
      doc.on('update', (_u: Uint8Array, origin: unknown) => {
        if (origin === provider || origin === local) return;
        dirty = true;
        if (!readPending(pageId)) writePending(pageId, Date.now());
      });
      const waitSaved = (timeoutMs = 12_000) =>
        !dirty && provider.unsyncedChanges === 0
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timer);
                waiters.delete(done);
                resolve();
              };
              const timer = setTimeout(done, timeoutMs);
              waiters.add(done);
            });
      setHandle({ doc, provider, waitSaved });
      cleanup = () => {
        offNetwork();
        awareness?.off('change', onAwareness);
        setHandle(null);
        provider.destroy();
        void local.destroy();
        doc.destroy();
      };
    };

    // 24시간 넘은 로컬 변경: 병합하지 않고 복사본만 남긴 뒤 지운다
    const pending = readPending(pageId);
    if (pending && Date.now() - pending > LOCAL_CHANGE_TTL_MS) {
      const old = new Y.Doc();
      const oldLocal = new IndexeddbPersistence(name, old);
      void oldLocal.whenSynced
        .then(async () => {
          set({ expiredLocal: snapshot(old) });
          await oldLocal.clearData();
        })
        .catch(() => {})
        .finally(() => {
          writePending(pageId, null);
          old.destroy();
          start();
        });
    } else start();

    return () => {
      alive = false;
      cleanup?.();
    };
  }, [pageId, user?.id, user?.name, enabled, epoch]);

  const dismiss = useCallback(
    (k: DismissKey) =>
      setState((s) => ({ ...s, [k]: k === 'large' || k === 'tooManyConnections' ? false : null })),
    [],
  );

  /** 첫 그리기를 Yjs로 바꿔도 되는가: 서버 동기화가 끝났거나, 오프라인이어도 로컬 문서가 있으면(COL-03) */
  const ready =
    !!handle &&
    (state.synced ||
      (state.localReady && handle.doc.getXmlFragment(YDOC_FIELDS.content).length > 0));
  return { handle, state, ready, dismiss };
}

/** BLK-09 저장 상태 문구 키 */
export function saveStatus(
  s: Pick<CollabState, 'status' | 'unsynced' | 'synced' | 'localReady'> & { offline?: boolean },
): {
  key: 'save.saved' | 'save.syncing' | 'save.offline' | 'save.offlinePending' | 'save.connecting';
  count: number;
} {
  // 처음 연결 중(connecting)은 오프라인이 아니다. 끊긴 뒤(disconnected)·브라우저 offline이면 오프라인
  if (s.offline)
    return s.unsynced > 0
      ? { key: 'save.offlinePending', count: s.unsynced }
      : { key: 'save.offline', count: 0 };
  if (s.status === 'connecting' && s.unsynced === 0) return { key: 'save.connecting', count: 0 };
  if (s.status !== 'connected')
    return s.unsynced > 0
      ? { key: 'save.offlinePending', count: s.unsynced }
      : { key: 'save.offline', count: 0 };
  if (s.unsynced > 0 || !s.synced) return { key: 'save.syncing', count: s.unsynced };
  return { key: 'save.saved', count: 0 };
}
