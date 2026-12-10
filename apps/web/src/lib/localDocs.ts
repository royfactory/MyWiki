// 로컬 문서(IndexedDB) 이름 규칙과 로그아웃 삭제. 무거운 공동 편집 코드(Yjs·Hocuspocus)를 첫 화면 번들에 끌어오지 않게 따로 둔다

export const IDB_PREFIX = 'libro:';
export const idbName = (userId: string, pageId: string) => `${IDB_PREFIX}${userId}:${pageId}`;

/** indexedDB.databases()가 없는 브라우저(구형 Firefox 등)를 위해 연 DB 이름을 기억한다 */
const REGISTRY = 'libro.idb.names';
/** 24시간 규칙용 "오프라인 변경 시작 시각" (useCollab) */
export const PENDING_PREFIX = 'libro.pending.';

function readRegistry(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(REGISTRY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function registerLocalDoc(name: string) {
  try {
    const list = readRegistry();
    if (!list.includes(name)) localStorage.setItem(REGISTRY, JSON.stringify([...list, name]));
  } catch {
    // 저장소를 못 쓰면 databases()에 기댄다
  }
}

/**
 * 하나 지우기. 열린 연결이 있으면 onblocked가 먼저 온다 — 요청은 살아 있어서 연결이 닫히면(편집기 unmount) 이어서 지워진다.
 * 그래도 안 끝나면 한 번 더 요청한다
 */
function deleteDb(name: string, timeoutMs: number, retry = true): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      if (retry) void deleteDb(name, timeoutMs, false).then(finish);
      else finish(false);
    }, timeoutMs);
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => finish(true);
    r.onerror = () => finish(false);
  });
}

/** 로그아웃: 이 브라우저의 세아리브로 로컬 문서(IndexedDB)와 보류 표시(localStorage)를 모두 지운다 (공용 PC 대비, 04 §6.6) */
export async function clearLocalDocs(timeoutMs = 3000) {
  const names = new Set(readRegistry());
  try {
    for (const d of (await indexedDB.databases?.()) ?? [])
      if (d.name?.startsWith(IDB_PREFIX)) names.add(d.name);
  } catch {
    // databases()가 없거나 막혔다 → 기억해 둔 이름만
  }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PENDING_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // 무시
  }
  const results = await Promise.all([...names].map((n) => deleteDb(n, timeoutMs)));
  const left = [...names].filter((_, i) => !results[i]);
  try {
    if (left.length) localStorage.setItem(REGISTRY, JSON.stringify(left));
    else localStorage.removeItem(REGISTRY);
  } catch {
    // 무시
  }
  return { deleted: names.size - left.length, left };
}
