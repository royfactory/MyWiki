import { maxRole, minRole, PAGE_ACTIONS, PROVISIONAL, roleAtLeast, } from '@libro/shared';
const DEFAULT_OPTIONS = { teamspaceOwnerSeesAll: PROVISIONAL.teamspaceOwnerSeesAll };
/**
 * 페이지에 대한 사용자 유효 역할 (휴지통·잠금 판단 전). null = 볼 수 없음.
 * 순서: 비활성 → 팀스페이스 소유자 → 경로 부여 최댓값 → 루트 경계면 팀스페이스 기본/비멤버/개인 공간 주인 → 보관 상한
 */
export function effectiveRole(f, opts = DEFAULT_OPTIONS) {
    if (!f.userActive)
        return null;
    let role = f.grantRole;
    if (f.page.atRoot) {
        if (f.teamspace) {
            if (f.teamspaceRole)
                role = maxRole(role, f.teamspace.memberRole);
            else if (f.teamspace.visibility === 'open' && f.teamspace.nonmemberRole !== 'none')
                role = maxRole(role, f.teamspace.nonmemberRole);
        }
        else if (f.page.ownerUserId === f.userId) {
            role = 'full';
        }
    }
    // 규칙 4 팀스페이스 소유자 full (D-PERM01: 상속 끊은 페이지까지 볼지)
    if (f.teamspace && f.teamspaceRole === 'owner' && (f.page.atRoot || opts.teamspaceOwnerSeesAll))
        role = 'full';
    // 규칙 6 보관된 팀스페이스는 view 상한
    if (f.teamspace?.archived)
        role = minRole(role, 'view');
    return role;
}
/** can(): 액션 판정 (04 §7.2 규칙 2·8·9) */
export function decide(action, f, opts = DEFAULT_OPTIONS) {
    const rule = PAGE_ACTIONS[action];
    const role = effectiveRole(f, opts);
    const isTrashAction = 'trash' in rule;
    // 휴지통 페이지는 trash.* 액션 + full만 (그 밖에는 존재를 숨긴다). 휴지통이 아닌 페이지의 trash.*도 숨긴다
    if (f.page.deleted !== isTrashAction)
        return { allowed: false, reason: 'not_found', role: null };
    if (!role)
        return { allowed: false, reason: 'not_found', role: null };
    if (f.page.deleted && role !== 'full')
        return { allowed: false, reason: 'not_found', role: null };
    if (!roleAtLeast(role, rule.minRole))
        return { allowed: false, reason: 'forbidden', role };
    if (f.page.locked && 'lockable' in rule)
        return { allowed: false, reason: 'locked', role };
    return { allowed: true, role };
}
//# sourceMappingURL=policy.js.map