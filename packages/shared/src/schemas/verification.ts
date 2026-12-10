import { z } from 'zod';
import { PageSummary, VerificationDto } from './page.js';

// VRF-01~03 문서 검증

/** PUT /pages/:id/verification (page.verify = full, 팀스페이스 소유자 포함). 만료 기본 = 워크스페이스 reviewMonths */
export const SetVerificationBody = z.object({
  expiresInMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]).optional(),
  /** 검증자 (기본 나). 그 페이지를 볼 수 있는 활성 멤버여야 한다 */
  verifierId: z.uuid().optional(),
});
export type SetVerificationBody = z.infer<typeof SetVerificationBody>;

/** PUT·DELETE 응답 (해제면 verification=null) */
export const VerificationMutationResponse = z.object({
  verification: VerificationDto.nullable(),
  seq: z.number().int(),
});
export type VerificationMutationResponse = z.infer<typeof VerificationMutationResponse>;

export const VerificationStatus = z.enum(['verified', 'expiring', 'expired', 'unverified']);
/** GET /teamspaces/:id/verifications?status=&sort= (팀스페이스 내용을 볼 수 있어야) — 볼 수 있는 페이지만 센다 */
export const VerificationListQuery = z.object({
  status: VerificationStatus.optional(),
  sort: z.enum(['expires', 'updated', 'title']).default('expires'),
});
export type VerificationListQuery = z.input<typeof VerificationListQuery>;
export const VerificationListResponse = z.object({
  counts: z.object({
    verified: z.number().int().nonnegative(),
    expiring: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    unverified: z.number().int().nonnegative(),
  }),
  items: z
    .array(
      z.object({
        page: PageSummary,
        status: VerificationStatus,
        verification: VerificationDto.nullable(),
      }),
    )
    .max(500),
});
export type VerificationListResponse = z.infer<typeof VerificationListResponse>;
