import { describe, expect, it } from 'vitest';
import { PAGE_ACTIONS, workspaceActionAllowed, WORKSPACE_ACTION_NAMES } from './actions.js';
import { maxRole, minRole, roleAtLeast, ROLE_RANK } from './roles.js';

describe('PERM-01 역할 순서', () => {
  it('PERM-01 view < comment < edit < full', () => {
    expect(ROLE_RANK.view < ROLE_RANK.comment).toBe(true);
    expect(ROLE_RANK.comment < ROLE_RANK.edit).toBe(true);
    expect(ROLE_RANK.edit < ROLE_RANK.full).toBe(true);
    expect(maxRole('view', null, 'edit', 'comment')).toBe('edit');
    expect(minRole('full', 'view')).toBe('view');
    expect(minRole(null, 'view')).toBeNull();
    expect(roleAtLeast('comment', 'edit')).toBe(false);
  });
});

describe('PERM-06 §19.1 액션 표', () => {
  // 03 §19.1 행 × 역할 (◯ = 허용)
  const MATRIX: Record<string, [boolean, boolean, boolean, boolean]> = {
    'page.read': [true, true, true, true],
    'version.read': [true, true, true, true],
    'page.export': [true, true, true, true],
    'page.favorite': [true, true, true, true],
    'page.follow': [true, true, true, true],
    'comment.create': [false, true, true, true],
    'comment.resolve': [false, true, true, true],
    'comment.edit_own': [false, true, true, true],
    'page.edit': [false, false, true, true],
    'db.edit': [false, false, true, true],
    'page.create_child': [false, false, true, true],
    'page.import': [false, false, true, true],
    'version.restore': [false, false, true, true],
    'template.save': [false, false, true, true],
    'page.move': [false, false, false, true],
    'page.trash': [false, false, false, true],
    'trash.read': [false, false, false, true],
    'trash.restore': [false, false, false, true],
    'trash.purge': [false, false, false, true],
    'page.share': [false, false, false, true],
    'page.inherit': [false, false, false, true],
    'page.lock': [false, false, false, true],
    'page.verify': [false, false, false, true],
    'comment.delete_any': [false, false, false, true],
  };
  it('PERM-06 표의 모든 액션이 매트릭스와 같다', () => {
    expect(Object.keys(PAGE_ACTIONS).sort()).toEqual(Object.keys(MATRIX).sort());
    for (const [action, row] of Object.entries(MATRIX)) {
      const min = PAGE_ACTIONS[action as keyof typeof PAGE_ACTIONS].minRole;
      (['view', 'comment', 'edit', 'full'] as const).forEach((r, i) =>
        expect(roleAtLeast(r, min), `${action} ${r}`).toBe(row[i]),
      );
    }
  });
  it('PAGE-05 잠금은 본문 편집·버전 복원만 막는다', () => {
    const lockable = Object.entries(PAGE_ACTIONS)
      .filter(([, r]) => 'lockable' in r)
      .map(([a]) => a)
      .sort();
    expect(lockable).toEqual(['page.edit', 'version.restore']);
  });
});

describe('PERM-06 §19.2 워크스페이스 동작', () => {
  it('WS-02 팀스페이스 생성은 설정이 all이면 멤버도, admins면 관리자만', () => {
    expect(workspaceActionAllowed('teamspace.create', { workspaceRole: 'member' })).toBe(true);
    expect(
      workspaceActionAllowed('teamspace.create', {
        workspaceRole: 'member',
        teamspaceCreation: 'admins',
      }),
    ).toBe(false);
    expect(
      workspaceActionAllowed('teamspace.create', {
        workspaceRole: 'admin',
        teamspaceCreation: 'admins',
      }),
    ).toBe(true);
  });
  it('PERM-06 관리자는 팀스페이스 멤버가 아니면 최상위 페이지를 못 만든다(⁶)', () => {
    expect(workspaceActionAllowed('teamspace.create_root_page', { workspaceRole: 'admin' })).toBe(
      false,
    );
    expect(
      workspaceActionAllowed('teamspace.create_root_page', {
        workspaceRole: 'admin',
        teamspaceRole: 'member',
      }),
    ).toBe(true);
  });
  it('PERM-06 관리자 지정은 소유자만, 워크스페이스 관리는 관리자 이상', () => {
    for (const a of WORKSPACE_ACTION_NAMES) expect(typeof a).toBe('string');
    expect(workspaceActionAllowed('workspace.manage_admins', { workspaceRole: 'admin' })).toBe(
      false,
    );
    expect(workspaceActionAllowed('workspace.manage_admins', { workspaceRole: 'owner' })).toBe(
      true,
    );
    expect(workspaceActionAllowed('workspace.manage', { workspaceRole: 'member' })).toBe(false);
    expect(
      workspaceActionAllowed('teamspace.manage', {
        workspaceRole: 'member',
        teamspaceRole: 'owner',
      }),
    ).toBe(true);
    expect(
      workspaceActionAllowed('teamspace.see_closed', {
        workspaceRole: 'member',
        teamspaceRole: null,
      }),
    ).toBe(false);
  });
});
