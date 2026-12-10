import {
  AdminMemberListResponse,
  AdminMemberResponse,
  AdminTeamspaceListResponse,
  AdminTeamspaceResponse,
  AdminWorkspaceDto,
  AuditLogListResponse,
  AuthConfigResponse,
  OwnershipTransferResponse,
  TransferPrivateResponse,
  type AdminMemberListQuery,
  type AdminTeamspaceListQuery,
  type AuditLogQuery,
  type BootstrapResponse,
  type UpdateAdminMemberBody,
  type UpdateAdminTeamspaceBody,
  type UpdateAdminWorkspaceBody,
} from '@libro/shared';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { apiUrl } from '../lib/basePath';
import { api, ApiError, getAccessToken, refreshSession } from './client';
import { qk } from './keys';

// ADM-01~04 관리 화면 · AUTH-02 로그인 설정. /admin/* 는 관리자·소유자만(멤버 403)

/** 빈 값은 빼고 쿼리 문자열 */
function qs(params: Record<string, string | number | undefined | null>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

// ── AUTH-02 ─────────────────────────────────────────────

export const fetchAuthConfig = async () =>
  AuthConfigResponse.parse(await api('GET', '/auth/config'));

export const useAuthConfig = () =>
  useQuery({ queryKey: qk.authConfig, queryFn: fetchAuthConfig, staleTime: 5 * 60_000 });

/** SSO 시작: 서버가 준 startUrl(base 포함) + returnTo(base 기준 앱 경로) */
export function ssoStartHref(startUrl: string, returnTo: string) {
  const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
  return `${startUrl}?returnTo=${encodeURIComponent(safe)}`;
}

// ── ADM-01 멤버 ──────────────────────────────────────────

export type MemberFilter = Pick<AdminMemberListQuery, 'q' | 'role' | 'department' | 'status'>;

export const useAdminMembers = (f: MemberFilter) =>
  useInfiniteQuery({
    queryKey: qk.adminMembers(f),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      AdminMemberListResponse.parse(
        await api('GET', `/admin/members${qs({ ...f, cursor: pageParam })}`, { signal }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

export const updateMember = async (id: string, body: UpdateAdminMemberBody) =>
  AdminMemberResponse.parse(await api('PATCH', `/admin/members/${id}`, { body })).member;

export const transferPrivate = async (id: string, toUserId: string) =>
  TransferPrivateResponse.parse(
    await api('POST', `/admin/members/${id}/transfer-private`, { body: { toUserId } }),
  );

export const transferOwnership = async (toUserId: string) =>
  OwnershipTransferResponse.parse(
    await api('POST', '/admin/ownership-transfer', { body: { toUserId } }),
  );

// ── ADM-02 팀스페이스 ────────────────────────────────────

export type TeamspaceFilter = Pick<AdminTeamspaceListQuery, 'q' | 'archived'>;

export const useAdminTeamspaces = (f: TeamspaceFilter) =>
  useInfiniteQuery({
    queryKey: qk.adminTeamspaces(f),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      AdminTeamspaceListResponse.parse(
        await api('GET', `/admin/teamspaces${qs({ ...f, cursor: pageParam })}`, { signal }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

export const updateAdminTeamspace = async (id: string, body: UpdateAdminTeamspaceBody) =>
  AdminTeamspaceResponse.parse(await api('PATCH', `/admin/teamspaces/${id}`, { body }));
export const deleteAdminTeamspace = (id: string) => api('DELETE', `/admin/teamspaces/${id}`);
export const joinAsAdmin = async (id: string) =>
  AdminTeamspaceResponse.parse(await api('POST', `/admin/teamspaces/${id}/join-as-admin`));

// ── ADM-03 워크스페이스 설정 ─────────────────────────────

export const useAdminWorkspace = () =>
  useQuery({
    queryKey: qk.adminWorkspace,
    queryFn: async () => AdminWorkspaceDto.parse(await api('GET', '/admin/workspace')),
  });

export const updateAdminWorkspace = async (body: UpdateAdminWorkspaceBody) =>
  AdminWorkspaceDto.parse(await api('PATCH', '/admin/workspace', { body }));

export const LOGO_MAX_BYTES = 5 * 1024 * 1024;
export const LOGO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

async function codeOf(res: Response) {
  try {
    return ((await res.json()) as { error?: { code?: string } }).error?.code ?? 'INTERNAL';
  } catch {
    return 'INTERNAL';
  }
}

/** 로고 바이트 업로드 (본문 = 이미지). 401이면 한 번 갱신하지 않는다 — 관리 화면에서 바로 쓰는 짧은 요청 */
export async function uploadLogo(file: File) {
  const res = await fetch(apiUrl('/admin/workspace/logo'), {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': file.type, authorization: `Bearer ${getAccessToken() ?? ''}` },
    body: file,
  });
  if (!res.ok) throw new ApiError(res.status, await codeOf(res), 'logo upload failed');
  return AdminWorkspaceDto.parse(await res.json());
}
export const deleteLogo = async () =>
  AdminWorkspaceDto.parse(await api('DELETE', '/admin/workspace/logo'));

/** 설정 저장 결과를 bootstrap(사이드바 로고·팀스페이스 만들기 버튼)에도 반영한다 */
export function applyWorkspace(qc: QueryClient, w: AdminWorkspaceDto) {
  qc.setQueryData(qk.adminWorkspace, w);
  qc.setQueryData<BootstrapResponse>(qk.bootstrap, (b) =>
    b
      ? {
          ...b,
          workspace: {
            ...b.workspace,
            name: w.name,
            logoUrl: w.logoUrl,
            settings: { ...b.workspace.settings, ...w.settings },
          },
        }
      : b,
  );
  rememberLogo(w.logoUrl);
}

// 로그인 화면은 인증 전이라 bootstrap이 없다 → 마지막으로 본 로고 주소를 기억해 둔다(만료되면 기본 표시)
const LOGO_KEY = 'libro.workspaceLogo';
export function rememberLogo(url: string | null | undefined) {
  try {
    if (url) localStorage.setItem(LOGO_KEY, url);
    else localStorage.removeItem(LOGO_KEY);
  } catch {
    // 저장소를 못 쓰면 기본 표시
  }
}
export function rememberedLogo(): string | null {
  try {
    return localStorage.getItem(LOGO_KEY);
  } catch {
    return null;
  }
}

// ── ADM-04 감사 로그 ─────────────────────────────────────

export type AuditFilter = Pick<AuditLogQuery, 'from' | 'to' | 'actorId' | 'action'>;

export const useAuditLogs = (f: AuditFilter) =>
  useInfiniteQuery({
    queryKey: qk.auditLogs(f),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      AuditLogListResponse.parse(
        await api('GET', `/admin/audit-logs${qs({ ...f, cursor: pageParam })}`, { signal }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });

/** CSV 내보내기: Bearer로 받아 blob 다운로드 (주소창 이동은 토큰이 없어 401) */
export async function exportAuditLogs(f: AuditFilter): Promise<void> {
  const path = `/admin/audit-logs/export${qs(f)}`;
  const send = () =>
    fetch(apiUrl(path), {
      credentials: 'same-origin',
      headers: { authorization: `Bearer ${getAccessToken() ?? ''}` },
    });
  let res = await send();
  if (res.status === 401) {
    // 토큰 만료면 한 번 갱신하고 다시
    if (await refreshSession()) res = await send();
  }
  if (!res.ok) throw new ApiError(res.status, await codeOf(res), 'export failed');
  const blob = await res.blob();
  const name =
    /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
    `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
