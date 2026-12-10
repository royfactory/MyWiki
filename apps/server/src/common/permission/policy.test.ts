import { describe, expect, it } from 'vitest';
import {
  PAGE_ACTION_NAMES,
  PAGE_ACTIONS,
  PAGE_ROLES,
  ROLE_RANK,
  type PageRole,
} from '@libro/shared';
import { decide, effectiveRole, type PermFacts } from './policy.js';

const U = 'u1';
const base = (
  patch: Partial<PermFacts> = {},
  page: Partial<PermFacts['page']> = {},
): PermFacts => ({
  userId: U,
  userActive: true,
  grantRole: null,
  teamspaceRole: null,
  teamspace: { visibility: 'open', memberRole: 'edit', nonmemberRole: 'view', archived: false },
  ...patch,
  page: {
    deleted: false,
    locked: false,
    atRoot: false,
    teamspaceId: 't1',
    ownerUserId: null,
    ...page,
  },
});

describe('PERM-06 §19.1 매트릭스 전 조합 (역할 × 액션)', () => {
  for (const role of PAGE_ROLES)
    for (const action of PAGE_ACTION_NAMES) {
      const rule = PAGE_ACTIONS[action];
      const trash = 'trash' in rule;
      const expected = ROLE_RANK[role] >= ROLE_RANK[rule.minRole];
      it(`PERM-06 ${role} × ${action} → ${expected ? '허용' : trash ? '404' : '403'}`, () => {
        const d = decide(action, base({ grantRole: role }, { deleted: trash }));
        expect(d.allowed).toBe(expected);
        if (!d.allowed) expect(d.reason).toBe(trash ? 'not_found' : 'forbidden');
      });
    }
  it('PERM-06 부여가 전혀 없으면 모든 액션이 404', () => {
    for (const action of PAGE_ACTION_NAMES)
      expect(
        decide(action, base()).allowed
          ? 'allowed'
          : (decide(action, base()) as { reason: string }).reason,
      ).toBe('not_found');
  });
});

describe('PERM-02 §20 유효 권한 규칙', () => {
  it('PERM-02 루트 경계면 팀스페이스 멤버는 member_role, 비멤버는 공개일 때 nonmember_role', () => {
    expect(effectiveRole(base({ teamspaceRole: 'member' }, { atRoot: true }))).toBe('edit');
    expect(effectiveRole(base({}, { atRoot: true }))).toBe('view');
    expect(
      effectiveRole(
        base(
          {
            teamspace: {
              visibility: 'open',
              memberRole: 'edit',
              nonmemberRole: 'none',
              archived: false,
            },
          },
          { atRoot: true },
        ),
      ),
    ).toBeNull();
  });
  it('WS-02 비공개 팀스페이스 비멤버는 루트에서도 볼 수 없다', () => {
    const closed = {
      visibility: 'closed' as const,
      memberRole: 'edit' as const,
      nonmemberRole: 'view' as const,
      archived: false,
    };
    expect(effectiveRole(base({ teamspace: closed }, { atRoot: true }))).toBeNull();
    expect(
      effectiveRole(base({ teamspace: closed, teamspaceRole: 'member' }, { atRoot: true })),
    ).toBe('edit');
  });
  it('PERM-02 경로 부여와 팀스페이스 기본 권한 중 최댓값', () => {
    expect(
      effectiveRole(base({ teamspaceRole: 'member', grantRole: 'full' }, { atRoot: true })),
    ).toBe('full');
    expect(
      effectiveRole(base({ teamspaceRole: 'member', grantRole: 'view' }, { atRoot: true })),
    ).toBe('edit');
  });
  it('PERM-03 상속을 끊은 페이지(경계 아래)는 팀스페이스 기본 권한이 더해지지 않는다', () => {
    expect(effectiveRole(base({ teamspaceRole: 'member' }, { atRoot: false }))).toBeNull();
    expect(
      effectiveRole(base({ teamspaceRole: 'member', grantRole: 'comment' }, { atRoot: false })),
    ).toBe('comment');
  });
  it('PERM-02 규칙 4 팀스페이스 소유자는 full, D-PERM01=false면 상속 끊은 페이지는 제외', () => {
    expect(effectiveRole(base({ teamspaceRole: 'owner' }, { atRoot: false }))).toBe('full');
    expect(
      effectiveRole(base({ teamspaceRole: 'owner' }, { atRoot: false }), {
        teamspaceOwnerSeesAll: false,
      }),
    ).toBeNull();
    expect(
      effectiveRole(base({ teamspaceRole: 'owner' }, { atRoot: true }), {
        teamspaceOwnerSeesAll: false,
      }),
    ).toBe('full');
  });
  it('PERM-02 §19.3 개인 공간은 주인만 full, 다른 사람은 부여가 있어야 본다', () => {
    const priv = { teamspace: null, teamspaceRole: null };
    expect(effectiveRole(base(priv, { atRoot: true, teamspaceId: null, ownerUserId: U }))).toBe(
      'full',
    );
    expect(
      effectiveRole(base(priv, { atRoot: true, teamspaceId: null, ownerUserId: 'other' })),
    ).toBeNull();
    expect(
      effectiveRole(
        base(
          { ...priv, grantRole: 'view' },
          { atRoot: true, teamspaceId: null, ownerUserId: 'other' },
        ),
      ),
    ).toBe('view');
  });
  it('PERM-02 규칙 6 보관된 팀스페이스는 view 상한, 비활성 사용자는 없음', () => {
    const archived = {
      visibility: 'open' as const,
      memberRole: 'edit' as const,
      nonmemberRole: 'view' as const,
      archived: true,
    };
    expect(
      effectiveRole(base({ teamspace: archived, teamspaceRole: 'owner' }, { atRoot: true })),
    ).toBe('view');
    expect(decide('page.edit', base({ teamspace: archived, grantRole: 'full' })).allowed).toBe(
      false,
    );
    expect(effectiveRole(base({ userActive: false, grantRole: 'full' }))).toBeNull();
  });
  it('VER-04 규칙 5 휴지통 페이지는 full의 trash.* 만, 그 밖은 404', () => {
    const trashed = (role: PageRole) => base({ grantRole: role }, { deleted: true });
    expect(decide('trash.restore', trashed('full')).allowed).toBe(true);
    expect(decide('trash.read', trashed('edit'))).toMatchObject({
      allowed: false,
      reason: 'not_found',
    });
    expect(decide('page.read', trashed('full'))).toMatchObject({
      allowed: false,
      reason: 'not_found',
    });
    expect(decide('trash.restore', base({ grantRole: 'full' }))).toMatchObject({
      allowed: false,
      reason: 'not_found',
    });
  });
  it('PAGE-05 잠긴 페이지는 본문 편집·버전 복원만 막고(locked), 댓글·공유는 그대로', () => {
    const locked = base({ grantRole: 'full' }, { locked: true });
    expect(decide('page.edit', locked)).toMatchObject({ allowed: false, reason: 'locked' });
    expect(decide('version.restore', locked)).toMatchObject({ allowed: false, reason: 'locked' });
    expect(decide('comment.create', locked).allowed).toBe(true);
    expect(decide('page.lock', locked).allowed).toBe(true);
    // 보기 권한자는 잠금보다 역할 부족(403)이 먼저
    expect(decide('page.edit', base({ grantRole: 'view' }, { locked: true }))).toMatchObject({
      reason: 'forbidden',
    });
  });
});
