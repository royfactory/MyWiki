import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull, ms } from '../../common/db/time.js';
// VRF-01~03 검증 상태 계산 (페이지 조회·검증 API·collab 저장이 같이 쓴다)
/** VRF-01 "검증 후 수정됨" 기준: 블록의 30% 이상이 바뀌면 (D-VRF 잠정, 08) */
export const VERIFY_MODIFIED_RATIO = 0.3;
/** VRF-02 만료 전 알림 (14일) */
export const VERIFY_DUE_SOON_DAYS = 14;
export function verificationStatus(expiresAt, now = Date.now()) {
    const exp = expiresAt ? ms(expiresAt) : null;
    if (exp !== null && exp < now)
        return 'expired';
    if (exp !== null && exp - now < VERIFY_DUE_SOON_DAYS * 86_400_000)
        return 'expiring';
    return 'verified';
}
export function toVerificationDto(v, verifiedBy) {
    return {
        status: verificationStatus(v.expires_at),
        verifiedBy,
        verifiedAt: iso(v.verified_at),
        expiresAt: isoOrNull(v.expires_at),
        modifiedAfter: v.modified_after,
    };
}
export async function loadVerification(db, users, ws, pageId) {
    const { rows } = await db.execute(sql `
    SELECT verifier_id, verified_at, expires_at, modified_after FROM page_verifications WHERE workspace_id = ${ws} AND page_id = ${pageId}`);
    const v = rows[0];
    if (!v)
        return null;
    return toVerificationDto(v, await users.one(ws, v.verifier_id));
}
/** 키 순서·null 속성과 무관한 직렬화 (DB의 JSON과 Y.Doc에서 다시 만든 JSON이 같게) */
function canonical(v) {
    if (Array.isArray(v))
        return `[${v.map(canonical).join(',')}]`;
    if (v && typeof v === 'object') {
        const entries = Object.entries(v)
            .filter(([, x]) => x !== null && x !== undefined)
            .map(([k, x]) => [k, canonical(x)])
            .filter(([, c]) => c !== '{}')
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, c]) => `${JSON.stringify(k)}:${c}`).join(',')}}`;
    }
    return JSON.stringify(v);
}
/** 최상위 블록별 내용 해시 (blockId → sha1). blockId 없는 블록은 순번 키 */
export function blockHashes(json) {
    const out = {};
    (json?.content ?? []).forEach((b, i) => {
        const { attrs, ...rest } = b;
        const { blockId, ...a } = (attrs ?? {});
        const key = typeof blockId === 'string' && blockId ? blockId : `#${i}`;
        out[key] = createHash('sha1')
            .update(canonical({ ...rest, attrs: a }))
            .digest('base64url')
            .slice(0, 16);
    });
    return out;
}
/** 바뀐 블록 비율: (검증 때 블록 중 바뀌거나 지워진 것 + 새 블록) / max(검증 때, 지금) */
export function changeRatio(verified, current) {
    const vk = Object.keys(verified);
    const ck = Object.keys(current);
    const base = Math.max(vk.length, ck.length);
    if (!base)
        return 0;
    let changed = 0;
    for (const k of vk)
        if (current[k] !== verified[k])
            changed++;
    for (const k of ck)
        if (!(k in verified))
            changed++;
    return Math.min(1, changed / base);
}
//# sourceMappingURL=verification.repo.js.map