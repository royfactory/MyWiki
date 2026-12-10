import { screen, waitFor, within } from '@testing-library/react';
import type { MeDto } from '@libro/shared';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ssoStartHref } from '../../api/admin';
import { setSession } from '../../api/client';
import { routes } from '../../app/routes';
import { useSession } from '../../stores/session';
import { useUi } from '../../stores/ui';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';

// 화면 전체(셸·라우터)를 그리는 흐름 테스트라 부하가 큰 VM에서는 기본 5초가 모자란다
vi.setConfig({ testTimeout: 20_000 });
const OWNER = { ...ME, role: 'owner' as const };
const U = (n: number) => `0193b6a0-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
const member = (over: Record<string, unknown> = {}) => ({
  id: U(1),
  name: '윤서연',
  avatarUrl: null,
  email: 'yoon.seoyeon@sae-a.test',
  department: '디자인팀',
  title: null,
  role: 'member',
  active: true,
  deactivatedAt: null,
  lastSeenAt: '2026-12-09T01:00:00Z',
  joinedAt: '2026-01-01T00:00:00Z',
  privatePageCount: 3,
  sso: true,
  ...over,
});
const tsItem = (over: Record<string, unknown> = {}) => ({
  id: U(50),
  name: '경영기획',
  icon: null,
  visibility: 'closed',
  archivedAt: null,
  createdAt: '2026-03-01T00:00:00Z',
  owners: [{ id: U(2), name: '최영희', avatarUrl: null }],
  memberCount: 4,
  isMember: false,
  ...over,
});
const WS = {
  id: ME.workspaceId,
  name: '세아상역',
  slug: 'sae-a',
  logoUrl: null,
  settings: {
    teamspaceCreation: 'all',
    maxFileMb: 100,
    trashDays: 30,
    reviewMonths: 6,
    emailDefault: true,
  },
};

let calls: { url: string; init: RequestInit }[] = [];
let respond: (url: string, init: RequestInit) => Response | undefined = () => undefined;

function setup(me: MeDto = ME) {
  setSession({ accessToken: 'A', accessTokenExpiresAt: '2026-12-10T05:00:00Z', user: me });
  useSession.setState({ status: 'authed', me });
  calls = mockFetch((url, init) => {
    const r = respond(url, init);
    if (r) return r;
    if (url.endsWith('/bootstrap')) return json({ ...BOOTSTRAP, me });
    if (url.includes('/admin/members?'))
      return json({
        items: [member(), member({ id: me.id, name: me.name, email: me.email, role: me.role })],
        nextCursor: 'c1',
        departments: ['디자인팀', '생산관리팀'],
      });
    if (url.includes('/admin/teamspaces?')) return json({ items: [tsItem()], nextCursor: null });
    if (url.endsWith('/admin/workspace') && (init.method ?? 'GET') === 'GET') return json(WS);
    if (url.includes('/admin/audit-logs?') || url.endsWith('/admin/audit-logs'))
      return json({
        items: [
          {
            id: U(90),
            action: 'member.deactivated',
            actor: { id: me.id, name: me.name, avatarUrl: null },
            targetType: 'user',
            targetId: U(1),
            data: { email: 'yoon.seoyeon@sae-a.test' },
            ip: '10.0.0.1',
            createdAt: '2026-12-10T01:00:00Z',
          },
        ],
        nextCursor: null,
      });
    if (url.includes('/users?')) return json({ items: [] });
    if (url.includes('/groups')) return json({ items: [] });
    if (url.endsWith('/me/sidebar')) return json({ teamspaceOrder: [], hiddenTeamspaces: [] });
    return json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503);
  });
  globalThis.WebSocket = class {} as unknown as typeof WebSocket;
}

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('min-width: 1024px'),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  useUi.setState({ sidebarCollapsed: false });
  respond = () => undefined;
});
afterEach(() => {
  setSession(null);
  useSession.setState({ status: 'loading', me: null });
});

describe('AUTH-02 SSO 로그인 버튼', () => {
  const anon = (config: unknown) => {
    useSession.setState({ status: 'anon', me: null });
    calls = mockFetch((url) =>
      url.endsWith('/auth/config')
        ? json(config)
        : json({ error: { code: 'SERVICE_UNAVAILABLE', message: '' } }, 503),
    );
  };
  it('AUTH-02 oidc.enabled면 "Microsoft 계정으로 계속하기", devLogin=false면 비밀번호 폼 숨김', async () => {
    anon({
      devLogin: false,
      oidc: { enabled: true, provider: 'mock-oidc', startUrl: '/api/v1/auth/oidc/start' },
    });
    renderRoutes(routes, '/login');
    expect(
      await screen.findByRole('button', { name: 'Microsoft 계정으로 계속하기' }),
    ).toBeEnabled();
    expect(screen.queryByLabelText('비밀번호')).not.toBeInTheDocument();
  });
  it('AUTH-02 devLogin=true·oidc 꺼짐이면 비밀번호 폼만', async () => {
    anon({ devLogin: true, oidc: { enabled: false, provider: null, startUrl: null } });
    renderRoutes(routes, '/login');
    expect(await screen.findByLabelText('비밀번호')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Microsoft 계정으로 계속하기' })).toBeNull();
  });
  it('AUTH-02 ?sso_error= 코드별 안내', async () => {
    anon({ devLogin: true, oidc: { enabled: true, provider: 'mock-oidc', startUrl: '/s' } });
    renderRoutes(routes, '/login?sso_error=deactivated');
    expect(await screen.findByRole('alert')).toHaveTextContent('비활성화된 계정입니다');
  });
  it('AUTH-02 시작 주소: startUrl?returnTo=앱 경로 (밖 주소는 /)', () => {
    expect(ssoStartHref('/b/api/v1/auth/oidc/start', '/p/1?x=1')).toBe(
      '/b/api/v1/auth/oidc/start?returnTo=%2Fp%2F1%3Fx%3D1',
    );
    expect(ssoStartHref('/s', '//evil.example')).toBe('/s?returnTo=%2F');
  });
});

describe('ADM 접근', () => {
  it('ADM-01 멤버가 /settings/admin으로 들어오면 403 안내, 설정 화면에 관리 링크 없음', async () => {
    const m = { ...ME, role: 'member' as const };
    setup(m);
    renderRoutes(routes, '/settings/admin');
    expect(
      // 관리 화면은 lazy 청크라 전체 검사 중 부하가 높으면 1초를 넘길 수 있다
      await screen.findByRole('heading', { name: '관리자만 볼 수 있습니다' }, { timeout: 10_000 }),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('/admin/'))).toBe(false);
  });
  it('ADM-01 관리자는 설정 화면에 "워크스페이스 관리" 링크, 그룹은 관리 아래 탭', async () => {
    setup();
    renderRoutes(routes, '/settings');
    await userEvent.click(await screen.findByRole('link', { name: '워크스페이스 관리' }));
    expect(await screen.findByRole('tab', { name: '그룹' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '멤버' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('ADM-01 멤버 관리', () => {
  it('ADM-01 목록: 이름·SSO·부서·마지막 접속·개인 페이지 수, 필터는 쿼리로, 커서 더 보기', async () => {
    setup();
    renderRoutes(routes, '/settings/admin/members');
    const table = await screen.findByRole('table', { name: '멤버 목록' });
    const row = within(table).getByRole('row', { name: /윤서연/ });
    expect(within(row).getByText('SSO')).toBeInTheDocument();
    expect(within(row).getByText('디자인팀')).toBeInTheDocument();
    expect(within(row).getByText('3')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '부서' }), '디자인팀');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '상태' }), 'deactivated');
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url.includes('department=%EB%94%94%EC%9E%90%EC%9D%B8%ED%8C%80') &&
            c.url.includes('status=deactivated'),
        ),
      ).toBe(true),
    );
    await userEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('cursor=c1'))).toBe(true));
  });

  it('ADM-01 관리자(소유자 아님)는 역할 변경 불가(배지), 소유자는 Select', async () => {
    setup();
    renderRoutes(routes, '/settings/admin');
    await screen.findByRole('table', { name: '멤버 목록' });
    expect(screen.queryByRole('button', { name: '윤서연님 역할 바꾸기' })).toBeNull();
  });

  it('ADM-01 소유자 역할 변경: "역할 바꾸기" → 대화상자 안 Select(방향키로 바로 확정되지 않음) → PATCH {role}', async () => {
    setup(OWNER);
    respond = (url, init) =>
      url.endsWith(`/admin/members/${U(1)}`) && init.method === 'PATCH'
        ? json({ member: member({ role: 'admin' }) })
        : undefined;
    renderRoutes(routes, '/settings/admin');
    await userEvent.click(await screen.findByRole('button', { name: '윤서연님 역할 바꾸기' }));
    const dlg = await screen.findByRole('dialog', { name: '윤서연님의 역할을 바꿀까요?' });
    const sel = within(dlg).getByRole('combobox', { name: '새 역할' });
    await waitFor(() => expect(sel).toHaveFocus());
    expect(sel).toHaveValue('admin');
    expect(calls.some((c) => c.init.method === 'PATCH')).toBe(false);
    await userEvent.click(within(dlg).getByRole('button', { name: '역할 바꾸기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.init.method === 'PATCH')!;
      expect(JSON.parse(String(p.init.body))).toEqual({ role: 'admin' });
    });
  });

  it('ADM-01 비활성화 확인창: "즉시 모든 기기에서 로그아웃", 처음 포커스는 취소 → PATCH {active:false}', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith(`/admin/members/${U(1)}`) && init.method === 'PATCH'
        ? json({ member: member({ active: false }) })
        : undefined;
    renderRoutes(routes, '/settings/admin');
    await userEvent.click(await screen.findByRole('button', { name: '윤서연님 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '비활성화' }));
    const dlg = await screen.findByRole('dialog', { name: '윤서연님을 비활성화할까요?' });
    expect(dlg).toHaveTextContent('즉시 모든 기기에서 로그아웃됩니다');
    await waitFor(() => expect(within(dlg).getByRole('button', { name: '취소' })).toHaveFocus());
    await userEvent.click(within(dlg).getByRole('button', { name: '비활성화' }));
    await waitFor(() => {
      const p = calls.find((c) => c.init.method === 'PATCH')!;
      expect(JSON.parse(String(p.init.body))).toEqual({ active: false });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('ADM-01 서버 오류 코드 i18n (ADMIN_SELF_CHANGE)', async () => {
    setup();
    respond = (url, init) =>
      init.method === 'PATCH'
        ? json({ error: { code: 'ADMIN_SELF_CHANGE', message: 'x' } }, 409)
        : undefined;
    renderRoutes(routes, '/settings/admin');
    await userEvent.click(await screen.findByRole('button', { name: '윤서연님 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '비활성화' }));
    const dlg = await screen.findByRole('dialog');
    await userEvent.click(within(dlg).getByRole('button', { name: '비활성화' }));
    expect(
      await screen.findByText('자기 자신의 역할이나 상태는 바꿀 수 없습니다.'),
    ).toBeInTheDocument();
  });

  it('ADM-01 비활성 사용자 개인 공간 넘기기: 대상 검색 → POST transfer-private', async () => {
    setup();
    respond = (url, init) => {
      if (url.includes('/admin/members?'))
        return json({
          items: [member({ active: false, deactivatedAt: '2026-12-10T00:00:00Z' })],
          nextCursor: null,
          departments: [],
        });
      if (url.includes('/users?'))
        return json({
          items: [
            {
              id: U(3),
              name: '박민수',
              avatarUrl: null,
              email: 'park.minsu@sae-a.test',
              department: null,
              title: null,
            },
          ],
        });
      if (url.endsWith('/transfer-private') && init.method === 'POST')
        return json({ rootPageIds: [], pageCount: 3 });
      return undefined;
    };
    renderRoutes(routes, '/settings/admin');
    await userEvent.click(await screen.findByRole('button', { name: '윤서연님 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '개인 공간 넘기기' }));
    const dlg = await screen.findByRole('dialog', { name: '윤서연님의 개인 공간 넘기기' });
    await userEvent.type(within(dlg).getByRole('combobox', { name: '받을 사람' }), '박');
    await userEvent.click(await within(dlg).findByRole('option', { name: /박민수/ }));
    await userEvent.click(within(dlg).getByRole('button', { name: '넘기기' }));
    await waitFor(() => {
      const p = calls.find((c) => c.url.endsWith('/transfer-private'))!;
      expect(JSON.parse(String(p.init.body))).toEqual({ toUserId: U(3) });
    });
  });

  it('ADM-01 소유권 이전은 이중 확인(이메일 입력 전에는 버튼 비활성)', async () => {
    setup(OWNER);
    respond = (url) =>
      url.endsWith('/admin/ownership-transfer')
        ? json({ from: member({ id: OWNER.id, role: 'admin' }), to: member({ role: 'owner' }) })
        : undefined;
    renderRoutes(routes, '/settings/admin');
    await userEvent.click(await screen.findByRole('button', { name: '윤서연님 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '소유권 이전' }));
    const dlg = await screen.findByRole('dialog', { name: '워크스페이스 소유권 이전' });
    await userEvent.click(within(dlg).getByRole('button', { name: '계속' }));
    const go = within(dlg).getByRole('button', { name: '소유권 이전' });
    expect(go).toBeDisabled();
    await userEvent.type(within(dlg).getByRole('textbox'), 'yoon.seoyeon@sae-a.test');
    await userEvent.click(go);
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith('/admin/ownership-transfer'))).toBe(true),
    );
  });
});

describe('ADM-02 팀스페이스 관리', () => {
  it('ADM-02 비공개 포함 목록(이름·소유자·멤버 수) + 관리자로 참여는 감사 로그 안내 후 POST', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith('/join-as-admin') && init.method === 'POST'
        ? json({ teamspace: tsItem({ isMember: true }), seq: 5 })
        : undefined;
    renderRoutes(routes, '/settings/admin/teamspaces');
    const table = await screen.findByRole('table', { name: '팀스페이스 목록' });
    const row = within(table).getByRole('row', { name: /경영기획/ });
    expect(within(row).getByText('최영희')).toBeInTheDocument();
    expect(within(row).getByText('4')).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: '경영기획 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '관리자로 참여' }));
    const dlg = await screen.findByRole('dialog', {
      name: '‘경영기획’ 팀스페이스에 관리자로 참여할까요?',
    });
    expect(dlg).toHaveTextContent('감사 로그에 남습니다');
    await userEvent.click(within(dlg).getByRole('button', { name: '관리자로 참여' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/join-as-admin'))).toBe(true));
  });

  it('ADM-02 보관 → PATCH {archived:true}, 삭제 → DELETE', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith(`/admin/teamspaces/${U(50)}`) && init.method === 'PATCH'
        ? json({ teamspace: tsItem({ archivedAt: '2026-12-10T00:00:00Z' }), seq: 6 })
        : url.endsWith(`/admin/teamspaces/${U(50)}`) && init.method === 'DELETE'
          ? json({ seq: 7 })
          : undefined;
    renderRoutes(routes, '/settings/admin/teamspaces');
    await userEvent.click(await screen.findByRole('button', { name: '경영기획 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '보관' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: '보관' }),
    );
    await waitFor(() => {
      const p = calls.find((c) => c.init.method === 'PATCH')!;
      expect(JSON.parse(String(p.init.body))).toEqual({ archived: true });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '경영기획 작업' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));
    // L10: 이름을 직접 입력해야 삭제, 화면에서 되돌릴 수 없다는 안내
    const del = await screen.findByRole('dialog', { name: '‘경영기획’ 팀스페이스를 삭제할까요?' });
    expect(del).toHaveTextContent('되돌릴 수 없고');
    const go = within(del).getByRole('button', { name: '삭제' });
    expect(go).toBeDisabled();
    await userEvent.type(within(del).getByRole('textbox'), '경영기획');
    await userEvent.click(go);
    await waitFor(() => expect(calls.some((c) => c.init.method === 'DELETE')).toBe(true));
  });
});

describe('ADM-03 워크스페이스 설정', () => {
  it('ADM-03 바뀐 값만 PATCH, 범위 밖이면 저장 막음, 저장하면 bootstrap 반영', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith('/admin/workspace') && init.method === 'PATCH'
        ? json({ ...WS, settings: { ...WS.settings, teamspaceCreation: 'admins', trashDays: 14 } })
        : undefined;
    const { qc } = renderRoutes(routes, '/settings/admin/workspace');
    const trash = await screen.findByRole('spinbutton', { name: '휴지통 보관 기간 (일)' });
    await userEvent.clear(trash);
    await userEvent.type(trash, '5');
    expect(trash).toHaveAccessibleDescription(/7~90 사이 정수/);
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    await userEvent.clear(trash);
    await userEvent.type(trash, '14');
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: '팀스페이스 만들기' }),
      'admins',
    );
    await userEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => {
      const p = calls.find((c) => c.init.method === 'PATCH')!;
      expect(JSON.parse(String(p.init.body))).toEqual({
        settings: { teamspaceCreation: 'admins', trashDays: 14 },
      });
    });
    await waitFor(() =>
      expect(
        (qc.getQueryData(['bootstrap']) as typeof BOOTSTRAP).workspace.settings.teamspaceCreation,
      ).toBe('admins'),
    );
  });

  it('WS-02 teamspaceCreation=admins면 멤버 사이드바에 "팀스페이스 만들기" 없음', async () => {
    const m = { ...ME, role: 'member' as const };
    setup(m);
    respond = (url) =>
      url.endsWith('/bootstrap')
        ? json({
            ...BOOTSTRAP,
            me: m,
            workspace: {
              ...BOOTSTRAP.workspace,
              settings: { ...BOOTSTRAP.workspace.settings, teamspaceCreation: 'admins' },
            },
          })
        : undefined;
    renderRoutes(routes, '/settings');
    await screen.findByRole('button', { name: '팀스페이스 둘러보기' });
    expect(screen.queryByRole('button', { name: '팀스페이스 만들기' })).toBeNull();
    expect(screen.queryByRole('link', { name: '워크스페이스 관리' })).toBeNull();
  });
});

describe('ADM-04 감사 로그', () => {
  it('ADM-04 종류 라벨 i18n, 종류 필터 쿼리, 행 상세, CSV는 Bearer로 받는다', async () => {
    setup();
    respond = (url) =>
      url.includes('/admin/audit-logs/export')
        ? new Response('a,b\n', {
            status: 200,
            headers: {
              'content-type': 'text/csv',
              'content-disposition': 'attachment; filename="audit.csv"',
            },
          })
        : undefined;
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => {};
    renderRoutes(routes, '/settings/admin/audit');
    const table = await screen.findByRole('table', { name: '감사 로그' });
    expect(within(table).getByText('멤버 비활성화')).toBeInTheDocument();
    await userEvent.click(within(table).getByRole('button', { name: '멤버 비활성화 상세' }));
    expect(within(table).getByText('10.0.0.1')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '종류' }), 'member.');
    await waitFor(() => expect(calls.some((c) => c.url.includes('action=member.'))).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'CSV 내보내기' }));
    await waitFor(() => {
      const ex = calls.find((c) => c.url.includes('/admin/audit-logs/export'))!;
      expect(ex.url).toContain('action=member.');
      expect((ex.init.headers as Record<string, string>).authorization).toBe('Bearer A');
    });
  });
});

describe('관리·M5 디자인 검토', () => {
  it('H1 메뉴 항목으로 연 대화상자를 닫으면 그 메뉴의 트리거(… 버튼)로 포커스가 돌아온다', async () => {
    setup();
    renderRoutes(routes, '/settings/admin');
    const trigger = await screen.findByRole('button', { name: '윤서연님 작업' });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('menuitem', { name: '비활성화' }));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('H2 AUDIT_ACTIONS 전체와 묶음(접두사) 모두 ko·en 번역이 있다', async () => {
    const { AUDIT_ACTIONS } = await import('@libro/shared');
    const ko = (await import('../../i18n/ko.json')).default as Record<string, string>;
    const en = (await import('../../i18n/en.json')).default as Record<string, string>;
    for (const a of AUDIT_ACTIONS) {
      expect(ko[`admin.audit.action.${a}`], a).toBeTruthy();
      expect(en[`admin.audit.action.${a}`], a).toBeTruthy();
      const c = a.split('.')[0];
      expect(ko[`admin.audit.category.${c}`], c).toBeTruthy();
      expect(ko[`admin.audit.group.${c}`], c).toBeTruthy();
    }
  });

  it('M5 감사 로그 요약은 사람이 읽는 문장(원본 JSON은 펼침 안에만)', async () => {
    const { auditSummary } = await import('./AuditAdmin');
    expect(
      auditSummary({
        action: 'workspace.settings_changed',
        data: { before: { trashDays: 31 }, after: { trashDays: 30 } },
      }),
    ).toBe('휴지통 보관 기간 (일): 31 → 30');
    expect(auditSummary({ action: 'db.csv_imported', data: { mode: 'append', rows: 2 } })).toBe(
      '기존 데이터베이스에 2행 추가',
    );
    expect(
      auditSummary({
        action: 'page.grant_added',
        data: { subjectType: 'group', role: 'edit', subjectId: 'x' },
      }),
    ).toBe('그룹에게 ‘편집’ 권한 추가');
  });

  it('L14 날짜 필터는 사용자 프로필 시간대의 그 날 0시', async () => {
    const { zonedDayStartIso, fmtDateTime } = await import('../../lib/format');
    expect(zonedDayStartIso('2026-12-10', 0, 'Asia/Seoul')).toBe('2026-12-09T15:00:00.000Z');
    expect(zonedDayStartIso('2026-12-10', 1, 'America/New_York')).toBe('2026-12-11T05:00:00.000Z');
    useSession.setState({ status: 'authed', me: { ...ME, timezone: 'America/New_York' } });
    expect(fmtDateTime('2026-12-10T01:00:00Z')).toContain('12. 9.');
  });

  it('M4 워크스페이스 설정 저장 뒤 폼을 다시 그리지 않고 상태 문장으로 포커스', async () => {
    setup();
    respond = (url, init) =>
      url.endsWith('/admin/workspace') && init.method === 'PATCH'
        ? json({ ...WS, settings: { ...WS.settings, trashDays: 14 } })
        : undefined;
    renderRoutes(routes, '/settings/admin/workspace');
    const trash = await screen.findByRole('spinbutton', { name: '휴지통 보관 기간 (일)' });
    await userEvent.clear(trash);
    await userEvent.type(trash, '14');
    await userEvent.click(screen.getByRole('button', { name: '저장' }));
    const status = await screen.findByText('워크스페이스 설정을 저장했습니다.');
    await waitFor(() => expect(status).toHaveFocus());
    expect(screen.getByRole('spinbutton', { name: '휴지통 보관 기간 (일)' })).toBe(trash);
  });
});
