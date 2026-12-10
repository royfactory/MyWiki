import { GroupDetailDto, GroupDto, GroupListResponse, type CreateGroupBody } from '@libro/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// WS-04 그룹. 목록은 누구나(공유·멤버 추가 검색), 바꾸기는 관리자

export const searchGroups = async (q: string, signal?: AbortSignal) =>
  GroupListResponse.parse(
    await api('GET', `/groups?${new URLSearchParams({ q })}`, signal ? { signal } : {}),
  ).items;

export const useGroups = (q: string, enabled = true) =>
  useQuery({
    queryKey: qk.groups(q),
    enabled,
    queryFn: ({ signal }) => searchGroups(q, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

export const useGroup = (id: string | null) =>
  useQuery({
    queryKey: qk.group(id ?? ''),
    enabled: !!id,
    queryFn: async () => GroupDetailDto.parse(await api('GET', `/groups/${id}`)),
  });

export const createGroup = async (body: CreateGroupBody) =>
  GroupDto.parse(await api('POST', '/groups', { body }));
export const renameGroup = async (id: string, name: string) =>
  GroupDto.parse(await api('PATCH', `/groups/${id}`, { body: { name } }));
export const deleteGroup = (id: string) => api('DELETE', `/groups/${id}`);
export const addGroupMembers = (id: string, userIds: string[]) =>
  api('POST', `/groups/${id}/members`, { body: { userIds } });
export const removeGroupMembers = (id: string, userIds: string[]) =>
  api('DELETE', `/groups/${id}/members`, { body: { userIds } });
