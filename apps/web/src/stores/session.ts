import type { MeDto } from '@libro/shared';
import { create } from 'zustand';
import { onSession, refreshSession } from '../api/client';

/** loading: 첫 refresh 중 · anon: 로그인 필요 · authed: Access 토큰 있음 */
export type SessionStatus = 'loading' | 'anon' | 'authed';

export const useSession = create<{ status: SessionStatus; me: MeDto | null }>(() => ({
  status: 'loading',
  me: null,
}));

// 로그인·갱신·로그아웃·만료가 모두 이 한 곳으로 들어온다
onSession((s) =>
  useSession.setState(s ? { status: 'authed', me: s.user } : { status: 'anon', me: null }),
);

let started = false;
/** 앱 시작 시: Refresh 쿠키로 세션을 되살린다(새로 고침해도 로그인 유지) */
export function startSession() {
  if (started) return;
  started = true;
  void refreshSession();
}
