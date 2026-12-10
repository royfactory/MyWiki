import {
  VerificationListResponse,
  VerificationMutationResponse,
  type PageDto,
  type SetVerificationBody,
} from '@libro/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from './client';
import { qk } from './keys';

// VRF-01~03 문서 검증

const apply = (qc: QueryClient, pageId: string, r: VerificationMutationResponse) => {
  qc.setQueryData<PageDto>(qk.page(pageId), (p) =>
    p ? { ...p, verification: r.verification } : p,
  );
  void qc.invalidateQueries({ queryKey: qk.verificationsAll });
  return r.verification;
};

export const verifyPage = async (qc: QueryClient, pageId: string, body: SetVerificationBody) =>
  apply(
    qc,
    pageId,
    VerificationMutationResponse.parse(await api('PUT', `/pages/${pageId}/verification`, { body })),
  );
export const unverifyPage = async (qc: QueryClient, pageId: string) =>
  apply(
    qc,
    pageId,
    VerificationMutationResponse.parse(await api('DELETE', `/pages/${pageId}/verification`)),
  );

export type VerificationFilter = 'verified' | 'expiring' | 'expired' | 'unverified' | '';
export const useVerifications = (
  teamspaceId: string,
  status: VerificationFilter,
  sort: 'expires' | 'updated' | 'title',
) =>
  useQuery({
    queryKey: qk.verifications(teamspaceId, status, sort),
    queryFn: async () => {
      const p = new URLSearchParams({ sort });
      if (status) p.set('status', status);
      return VerificationListResponse.parse(
        await api('GET', `/teamspaces/${teamspaceId}/verifications?${p}`),
      );
    },
  });
