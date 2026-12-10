import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearLocalDocs, registerLocalDoc } from './localDocs';

// 04 §6.6 로그아웃하면 로컬 문서 삭제 (M2 보안: databases() 없는 브라우저, onblocked, libro.pending.*)

type Req = {
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onblocked: (() => void) | null;
};

function fakeIdb(opts: { databases?: string[]; blockFirst?: Set<string> }) {
  const deleted: string[] = [];
  const reqs = new Map<string, Req[]>();
  const idb = {
    ...(opts.databases ? { databases: async () => opts.databases!.map((name) => ({ name })) } : {}),
    deleteDatabase: (name: string) => {
      const r: Req = { onsuccess: null, onerror: null, onblocked: null };
      (reqs.get(name) ?? reqs.set(name, []).get(name)!).push(r);
      setTimeout(() => {
        if (opts.blockFirst?.has(name)) r.onblocked?.();
        else {
          deleted.push(name);
          r.onsuccess?.();
        }
      }, 0);
      return r;
    },
  };
  vi.stubGlobal('indexedDB', idb);
  return {
    deleted,
    /** 편집기가 unmount돼 연결이 닫힌 것처럼: 막혀 있던 요청을 끝낸다 */
    unblock: (name: string) => {
      opts.blockFirst?.delete(name);
      deleted.push(name);
      for (const r of reqs.get(name) ?? []) r.onsuccess?.();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('로그아웃 로컬 문서 삭제', () => {
  it('databases()가 없으면 기억해 둔 이름으로 지우고, libro.pending.*도 지운다', async () => {
    const idb = fakeIdb({});
    registerLocalDoc('libro:u1:p1');
    registerLocalDoc('libro:u1:p2');
    localStorage.setItem('libro.pending.p1', '123');
    localStorage.setItem('libro.theme', 'dark');
    const r = await clearLocalDocs(50);
    expect(idb.deleted.sort()).toEqual(['libro:u1:p1', 'libro:u1:p2']);
    expect(r.left).toEqual([]);
    expect(localStorage.getItem('libro.pending.p1')).toBeNull();
    expect(localStorage.getItem('libro.theme')).toBe('dark');
    expect(localStorage.getItem('libro.idb.names')).toBeNull();
  });

  it('databases()가 있으면 그 목록(libro: 접두어만)과 기억한 이름을 합쳐 지운다', async () => {
    const idb = fakeIdb({ databases: ['libro:u1:a', 'other-app'] });
    registerLocalDoc('libro:u1:b');
    await clearLocalDocs(50);
    expect(idb.deleted.sort()).toEqual(['libro:u1:a', 'libro:u1:b']);
  });

  it('onblocked면 연결이 닫힐 때(편집기 unmount)까지 기다렸다 지운다', async () => {
    const idb = fakeIdb({ databases: ['libro:u1:a'], blockFirst: new Set(['libro:u1:a']) });
    const p = clearLocalDocs(1000);
    await new Promise((r) => setTimeout(r, 10));
    expect(idb.deleted).toEqual([]);
    idb.unblock('libro:u1:a');
    const r = await p;
    expect(r.left).toEqual([]);
  });

  it('끝내 막혀 있으면 이름을 남겨 다음 로그아웃 때 다시 지운다', async () => {
    fakeIdb({ databases: ['libro:u1:a'], blockFirst: new Set(['libro:u1:a']) });
    const r = await clearLocalDocs(20);
    expect(r.left).toEqual(['libro:u1:a']);
    expect(localStorage.getItem('libro.idb.names')).toContain('libro:u1:a');
  });
});
