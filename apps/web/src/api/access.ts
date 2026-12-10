import {
  AccessMutationResponse,
  AccessRequestAccepted,
  AccessRequestDto,
  InheritPreviewResponse,
  PageAccessResponse,
  type CreateGrantBody,
  type PageRole,
} from '@libro/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// PERM-02~05 공유·상속·접근 요청 (04 §7.4)

export const usePageAccess = (pageId: string | null) =>
  useQuery({
    queryKey: qk.access(pageId ?? ''),
    enabled: !!pageId,
    queryFn: async () => PageAccessResponse.parse(await api('GET', `/pages/${pageId}/access`)),
  });

const put = (qc: QueryClient, pageId: string) => (r: AccessMutationResponse) => {
  qc.setQueryData(qk.access(pageId), r.access);
  // 내 권한·자물쇠가 바뀌었을 수 있다
  void qc.invalidateQueries({ queryKey: qk.page(pageId) });
  return r.access;
};

export const addGrant = async (qc: QueryClient, pageId: string, body: CreateGrantBody) =>
  put(
    qc,
    pageId,
  )(AccessMutationResponse.parse(await api('POST', `/pages/${pageId}/grants`, { body })));
export const changeGrant = async (
  qc: QueryClient,
  pageId: string,
  grantId: string,
  role: PageRole,
) =>
  put(
    qc,
    pageId,
  )(
    AccessMutationResponse.parse(
      await api('PATCH', `/pages/${pageId}/grants/${grantId}`, { body: { role } }),
    ),
  );
export const removeGrant = async (qc: QueryClient, pageId: string, grantId: string) =>
  put(
    qc,
    pageId,
  )(AccessMutationResponse.parse(await api('DELETE', `/pages/${pageId}/grants/${grantId}`)));
export const setInherit = async (qc: QueryClient, pageId: string, inherit: boolean) => {
  const r = put(
    qc,
    pageId,
  )(
    AccessMutationResponse.parse(
      await api('PUT', `/pages/${pageId}/inherit`, { body: { inherit } }),
    ),
  );
  void qc.invalidateQueries({ queryKey: qk.treeAll });
  return r;
};
export const inheritPreview = async (pageId: string, inherit: boolean) =>
  InheritPreviewResponse.parse(
    await api('GET', `/pages/${pageId}/inherit-preview?inherit=${inherit}`),
  );

/** PERM-05 접근 요청. 페이지가 있든 없든 같은 응답(202) */
export const requestAccess = async (pageId: string, reason?: string) =>
  AccessRequestAccepted.parse(
    await api('POST', '/access-requests', {
      body: { pageId, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
    }),
  );
export const approveAccess = async (id: string, role: PageRole) =>
  AccessRequestDto.parse(await api('POST', `/access-requests/${id}/approve`, { body: { role } }));
export const denyAccess = async (id: string) =>
  AccessRequestDto.parse(await api('POST', `/access-requests/${id}/deny`));
