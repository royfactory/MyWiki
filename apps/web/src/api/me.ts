import {
  MeDto,
  RevokeSessionsResponse,
  SessionListResponse,
  type UpdateMeBody,
} from '@libro/shared';
import { useQuery } from '@tanstack/react-query';
import { apiUrl } from '../lib/basePath';
import { api, ApiError, getAccessToken } from './client';
import { qk } from './keys';

// AUTH-03·04 프로필·세션

export const updateMe = async (body: UpdateMeBody) =>
  MeDto.parse(await api('PATCH', '/me', { body }));

/** PUT /me/avatar: 본문은 이미지 바이트 그대로 */
export async function uploadAvatar(file: File): Promise<MeDto> {
  const res = await fetch(apiUrl('/me/avatar'), {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': file.type, authorization: `Bearer ${getAccessToken() ?? ''}` },
    body: file,
  });
  if (!res.ok) {
    let code = 'INTERNAL';
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      // 본문 없음
    }
    throw new ApiError(res.status, code, 'avatar upload failed');
  }
  return MeDto.parse(await res.json());
}
export const deleteAvatar = async () => MeDto.parse(await api('DELETE', '/me/avatar'));

export const useSessions = () =>
  useQuery({
    queryKey: qk.sessions,
    queryFn: async () => SessionListResponse.parse(await api('GET', '/me/sessions')).items,
  });
export const revokeSession = (id: string) => api('DELETE', `/me/sessions/${id}`);
export const revokeOtherSessions = async () =>
  RevokeSessionsResponse.parse(await api('DELETE', '/me/sessions'));
