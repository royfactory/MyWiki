import { BacklinksResponse, FollowResponse, MentionSuggestResponse } from '@libro/shared';
import { useQuery } from '@tanstack/react-query';
import { avatarSrc } from '../lib/basePath';
import { api } from './client';
import { qk } from './keys';

/** LINK-01~03 GET /mentions/suggest (사람·페이지·날짜, pageId를 주면 canView) */
export async function suggestMentions(q: string, pageId: string | undefined, signal?: AbortSignal) {
  const p = new URLSearchParams({ q, limit: '8' });
  if (pageId) p.set('pageId', pageId);
  const r = MentionSuggestResponse.parse(
    await api('GET', `/mentions/suggest?${p}`, signal ? { signal } : {}),
  );
  // 서명된 아바타 경로는 이 화면의 base path로
  return { ...r, users: r.users.map((u) => ({ ...u, avatarUrl: avatarSrc(u.avatarUrl) })) };
}

/** LINK-04 백링크 */
export const useBacklinks = (pageId: string) =>
  useQuery({
    queryKey: qk.backlinks(pageId),
    queryFn: async () => BacklinksResponse.parse(await api('GET', `/pages/${pageId}/backlinks`)),
    staleTime: 60_000,
  });

/** NOTI-02 페이지 팔로우 */
export const setFollow = async (pageId: string, on: boolean) =>
  FollowResponse.parse(await api(on ? 'PUT' : 'DELETE', `/pages/${pageId}/follow`)).following;
