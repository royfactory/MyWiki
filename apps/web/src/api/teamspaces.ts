import {
  SeqResponse,
  TeamspaceDto,
  TeamspaceListResponse,
  TeamspaceMemberListResponse,
  TeamspaceMembersMutationResponse,
  TeamspaceMutationResponse,
  UserSearchResponse,
  type AddTeamspaceMembersBody,
  type CreateTeamspaceBody,
  type TeamspaceMemberRole,
  type UpdateTeamspaceBody,
} from '@libro/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// WS-02·03 팀스페이스

export const useTeamspaces = (archived = false) =>
  useQuery({
    queryKey: qk.teamspaces(archived),
    queryFn: async () =>
      TeamspaceListResponse.parse(await api('GET', `/teamspaces?archived=${archived}`)).items,
    staleTime: 30_000,
  });

export const createTeamspace = async (body: CreateTeamspaceBody) =>
  TeamspaceMutationResponse.parse(await api('POST', '/teamspaces', { body })).teamspace;
export const updateTeamspace = async (id: string, body: UpdateTeamspaceBody) =>
  TeamspaceMutationResponse.parse(await api('PATCH', `/teamspaces/${id}`, { body })).teamspace;
export const archiveTeamspace = async (id: string) =>
  TeamspaceMutationResponse.parse(await api('POST', `/teamspaces/${id}/archive`)).teamspace;
export const unarchiveTeamspace = async (id: string) =>
  TeamspaceMutationResponse.parse(await api('POST', `/teamspaces/${id}/unarchive`)).teamspace;
export const deleteTeamspace = async (id: string) =>
  SeqResponse.parse(await api('DELETE', `/teamspaces/${id}`));
export const joinTeamspace = async (id: string) =>
  TeamspaceMutationResponse.parse(await api('POST', `/teamspaces/${id}/join`)).teamspace;
export const leaveTeamspace = async (id: string) =>
  TeamspaceMutationResponse.parse(await api('POST', `/teamspaces/${id}/leave`)).teamspace;

export const useMembers = (id: string | null) =>
  useQuery({
    queryKey: qk.members(id ?? ''),
    enabled: !!id,
    queryFn: async () =>
      TeamspaceMemberListResponse.parse(await api('GET', `/teamspaces/${id}/members`)).items,
  });

export const addMembers = async (id: string, body: AddTeamspaceMembersBody) =>
  TeamspaceMembersMutationResponse.parse(await api('POST', `/teamspaces/${id}/members`, { body }))
    .items;
export const updateMember = async (id: string, subjectId: string, role: TeamspaceMemberRole) =>
  TeamspaceMembersMutationResponse.parse(
    await api('PATCH', `/teamspaces/${id}/members/${subjectId}`, { body: { role } }),
  ).items;
export const removeMember = async (id: string, subjectId: string) =>
  TeamspaceMembersMutationResponse.parse(
    await api('DELETE', `/teamspaces/${id}/members/${subjectId}`),
  ).items;

/** GET /users?q=&limit= (멤버 추가·멘션 자동완성, 활성 멤버만) */
export const useUserSearch = (q: string) =>
  useQuery({
    queryKey: qk.users(q),
    enabled: q.trim().length > 0,
    queryFn: async () =>
      UserSearchResponse.parse(
        await api('GET', `/users?${new URLSearchParams({ q: q.trim(), limit: '20' })}`),
      ).items,
    staleTime: 30_000,
  });
export const useTeamspace = (id: string | null) =>
  useQuery({
    queryKey: [...qk.teamspacesAll, 'one', id ?? ''],
    enabled: !!id,
    queryFn: async () => TeamspaceDto.parse(await api('GET', `/teamspaces/${id}`)),
  });
