import { createHash } from 'node:crypto';
import type { DbOrTx } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import type { VerificationDto } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull, ms } from '../../common/db/time.js';
import type { UserRefs } from '../users/user-refs.js';
import { PROVISIONAL } from '@libro/shared';

// VRF-01~03 검증 상태 계산 (페이지 조회·검증 API·collab 저장이 같이 쓴다)

/** VRF-01 "검증 후 수정됨" 기준: 블록의 30% 이상이 바뀌면 (D-VRF 잠정, 08) */
export const VERIFY_MODIFIED_RATIO = PROVISIONAL.verifyModifiedRatio; // D-VRF02
/** VRF-02 만료 전 알림 (14일) */
export const VERIFY_DUE_SOON_DAYS = PROVISIONAL.verifyDueSoonDays; // D-VRF03

type Row = {
  verifier_id: string | null;
  verified_at: Date | string;
  expires_at: Date | string | null;
  modified_after: boolean;
};

export function verificationStatus(
  expiresAt: Date | string | null,
  now = Date.now(),
): VerificationDto['status'] {
  const exp = expiresAt ? ms(expiresAt) : null;
  if (exp !== null && exp < now) return 'expired';
  if (exp !== null && exp - now < VERIFY_DUE_SOON_DAYS * 86_400_000) return 'expiring';
  return 'verified';
}

export function toVerificationDto(
  v: Row,
  verifiedBy: VerificationDto['verifiedBy'],
): VerificationDto {
  return {
    status: verificationStatus(v.expires_at),
    verifiedBy,
    verifiedAt: iso(v.verified_at),
    expiresAt: isoOrNull(v.expires_at),
    modifiedAfter: v.modified_after,
  };
}

export async function loadVerification(
  db: DbOrTx,
  users: UserRefs,
  ws: string,
  pageId: string,
): Promise<VerificationDto | null> {
  const { rows } = await db.execute<Row>(sql`
    SELECT verifier_id, verified_at, expires_at, modified_after FROM page_verifications WHERE workspace_id = ${ws} AND page_id = ${pageId}`);
  const v = rows[0];
  if (!v) return null;
  return toVerificationDto(v, await users.one(ws, v.verifier_id));
}

/** 키 순서·null 속성과 무관한 직렬화 (DB의 JSON과 Y.Doc에서 다시 만든 JSON이 같게) */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== null && x !== undefined)
      .map(([k, x]) => [k, canonical(x)] as const)
      .filter(([, c]) => c !== '{}')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, c]) => `${JSON.stringify(k)}:${c}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** 최상위 블록별 내용 해시 (blockId → sha1). blockId 없는 블록은 순번 키 */
export function blockHashes(json: JSONContent | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  (json?.content ?? []).forEach((b, i) => {
    const { attrs, ...rest } = b;
    const { blockId, ...a } = (attrs ?? {}) as Record<string, unknown>;
    const key = typeof blockId === 'string' && blockId ? blockId : `#${i}`;
    out[key] = createHash('sha1')
      .update(canonical({ ...rest, attrs: a }))
      .digest('base64url')
      .slice(0, 16);
  });
  return out;
}

/** 바뀐 블록 비율: (검증 때 블록 중 바뀌거나 지워진 것 + 새 블록) / max(검증 때, 지금) */
export function changeRatio(
  verified: Record<string, string>,
  current: Record<string, string>,
): number {
  const vk = Object.keys(verified);
  const ck = Object.keys(current);
  const base = Math.max(vk.length, ck.length);
  if (!base) return 0;
  let changed = 0;
  for (const k of vk) if (current[k] !== verified[k]) changed++;
  for (const k of ck) if (!(k in verified)) changed++;
  return Math.min(1, changed / base);
}
