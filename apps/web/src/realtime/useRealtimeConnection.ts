import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { logout } from '../api/client';
import { RealtimeClient } from './client';
import { dispatchEphemeral } from './ephemeral';
import { whenIdle } from '../lib/firstScreen';
import { applyEvent } from './handlers';

let shared: RealtimeClient | null = null;
export const realtimeClient = () => shared;

// 열린 페이지 구독(sub)을 여러 화면이 같이 쓴다 (페이지 화면 + 인라인 DB + 행 피크). 참조 수로 모아 한 목록으로 보낸다
const subs = new Map<string, number>();
const pushSubs = () => shared?.setPages([...subs.keys()]);
/** 페이지(·DB) 이벤트 구독. 돌려준 함수로 푼다 */
export function subscribePages(ids: string[]): () => void {
  for (const id of ids) subs.set(id, (subs.get(id) ?? 0) + 1);
  pushSubs();
  return () => {
    for (const id of ids) {
      const n = (subs.get(id) ?? 1) - 1;
      if (n <= 0) subs.delete(id);
      else subs.set(id, n);
    }
    pushSubs();
  };
}

/** 셸이 bootstrap을 받은 뒤 한 번: 이벤트 연결을 연다(클라이언트당 1개, RT-02) */
export function useRealtimeConnection(cursor: number | undefined) {
  const qc = useQueryClient();
  const ready = cursor !== undefined;
  const first = useRef(cursor);
  first.current ??= cursor;
  useEffect(() => {
    const start = first.current;
    if (!ready || start === undefined) return;
    const client = new RealtimeClient({
      onEvent: (ev) => applyEvent(qc, ev),
      onResync: () => void qc.invalidateQueries(),
      onRevoked: () => void logout(),
      onEphemeral: dispatchEphemeral,
    });
    shared = client;
    if (subs.size) client.setPages([...subs.keys()]);
    // NFR-01 첫 화면(페이지·bootstrap 요청과 그리기)이 먼저 — 연결은 한가할 때. 빠진 이벤트는 커서로 다시 받는다
    let started = false;
    whenIdle(() => {
      if (shared !== client) return;
      started = true;
      client.start(start);
    });
    return () => {
      if (started) client.stop();
      if (shared === client) shared = null;
    };
    // 커서는 처음 연결할 때만 쓴다(이후는 클라이언트가 이어 간다) → 의존성은 "커서를 받았는가"만
  }, [qc, ready]);
}
