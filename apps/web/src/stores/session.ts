import type { MeDto } from '@libro/shared';
import { create } from 'zustand';
import { onSession, refreshSession } from '../api/client';
import { applyProfileLanguage } from '../i18n';

/** loading: 첫 refresh 중 · anon: 로그인 필요 · authed: Access 토큰 있음 */
export type SessionStatus = 'loading' | 'anon' | 'authed';

export const useSession = create<{ status: SessionStatus; me: MeDto | null }>(() => ({
  status: 'loading',
  me: null,
}));

// 로그인·갱신·로그아웃·만료가 모두 이 한 곳으로 들어온다
onSession((s) => {
  // UX-02 화면 언어는 서버 프로필(me.locale)을 따른다 — 다른 기기·브라우저에서 바꾼 언어도 로그인(세션 복원)하면
  // 따라온다. 이미 로그인된 뒤의 토큰 갱신에서는 다시 불러오지 않는다(쓰던 화면을 지우지 않게)
  const first = useSession.getState().status !== 'authed';
  if (s && first && import.meta.env.MODE !== 'test' && applyProfileLanguage(s.user.locale)) return;
  useSession.setState(s ? { status: 'authed', me: s.user } : { status: 'anon', me: null });
});

let started: Promise<unknown> | null = null;
/** 앱 시작 시: Refresh 쿠키로 세션을 되살린다(새로 고침해도 로그인 유지). 결과(세션 또는 null) */
export function startSession(): Promise<unknown> {
  started ??= refreshSession();
  return started;
}
