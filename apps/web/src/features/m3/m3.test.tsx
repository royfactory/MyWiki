import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { qk } from '../../api/keys';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { useSession } from '../../stores/session';
import { NotFoundPage } from '../errors/NotFoundPage';
import { Highlighted } from '../search/Highlight';
import { QuickSearch } from '../search/QuickSearch';
import { ShareDialogHost } from '../sharing/ShareDialog';
import { openShare, closeShare } from '../sharing/store';
import { verificationLabel } from '../verification/Verification';
import { DiffView } from '../versions/VersionsPanel';
import { QueryClient } from '@tanstack/react-query';

// M3 (위키로 관리한다): PERM-02~05, SRCH-01, VER-03, VRF-01

const PG = '0193b6a0-0000-7000-8000-000000000201';
const PARENT = '0193b6a0-0000-7000-8000-000000000202';
const GRANT = '0193b6a0-0000-7000-8000-000000000d01';
const U2 = { id: '0193b6a0-0000-7000-8000-0000000000bb', name: '박민수', avatarUrl: null };
const subject = (type: string, id: string, name: string) => ({
  type,
  id,
  name,
  avatarUrl: null,
  memberCount: type === 'user' ? null : 3,
});
const access = (inherit = true) => ({
  pageId: PG,
  inherit,
  boundaryPageId: null,
  myRole: 'edit',
  canShare: true,
  entries: [
    {
      subject: subject('user', U2.id, U2.name),
      role: 'edit',
      source: { type: 'direct', grantId: GRANT, copiedFromInherit: false },
    },
    {
      subject: subject('group', '0193b6a0-0000-7000-8000-000000000e01', '영업'),
      role: 'view',
      source: { type: 'inherited', pageId: PARENT, pageTitle: '제품 매뉴얼' },
    },
    {
      subject: subject('user', ME.id, ME.name),
      role: 'full',
      source: { type: 'inherited', pageId: PARENT, pageTitle: null },
    },
  ],
});
const page = {
  id: PG,
  workspaceId: BOOTSTRAP.workspace.id,
  teamspaceId: BOOTSTRAP.teamspaces[0]!.id,
  ownerUserId: null,
  parentId: null,
  kind: 'page',
  databaseId: null,
  title: '주간 회의록',
  icon: null,
  cover: null,
  fullWidth: false,
  smallText: false,
  font: 'default',
  inherit: true,
  locked: null,
  myRole: 'edit',
  allowedActions: ['page.read', 'page.edit', 'page.share', 'page.inherit'],
  readOnlyReason: null,
  createdAt: '2026-12-10T00:00:00Z',
  createdBy: null,
  updatedAt: '2026-12-10T00:00:00Z',
  updatedBy: null,
  breadcrumb: { root: { type: 'private' }, items: [] },
  contentJson: { type: 'doc', content: [] },
  docVersion: 1,
  verification: null,
};

beforeEach(() => useSession.setState({ status: 'authed', me: ME }));
afterEach(() => {
  closeShare();
  useSession.setState({ status: 'loading', me: null });
});

describe('PERM-02~04 공유 대화상자 (06 §5.5)', () => {
  it('PERM-04 부여 목록에 출처: 직접 · ‘제품 매뉴얼’에서 상속(링크) · 볼 수 없는 상위 페이지에서 상속. 상속된 것은 역할 비활성', async () => {
    mockFetch((url) => {
      if (url.endsWith(`/pages/${PG}/access`)) return json(access());
      if (url.endsWith(`/pages/${PG}`)) return json(page);
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      return json({ items: [] });
    });
    renderRoutes([{ path: '/', element: <ShareDialogHost /> }]);
    act(() => openShare(PG));
    const dlg = await screen.findByRole('dialog', { name: /공유/ });
    const list = await within(dlg).findByRole('list', { name: '권한이 있는 사람' });
    expect(within(list).getByText('직접')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: '‘제품 매뉴얼’에서 상속' })).toHaveAttribute(
      'href',
      `/p/${PARENT}`,
    );
    expect(within(list).getByText('볼 수 없는 상위 페이지에서 상속')).toBeInTheDocument();
    expect(within(list).getByRole('combobox', { name: '박민수의 권한' })).toBeEnabled();
    // M3 검토 H6: 상속된 부여는 비활성 Select 대신 읽기 전용 글자 + 이유 버튼
    expect(within(list).queryByRole('combobox', { name: '영업의 권한' })).toBeNull();
    expect(
      within(list).getByRole('button', {
        name: /^영업: .* 상속된 권한이라 여기서 바꿀 수 없습니다/,
      }),
    ).toBeInTheDocument();
  });

  it('PERM-02 자기 역할(편집)보다 높은 "전체 권한"은 고를 수 없고, 검색해 고른 뒤 초대 → POST /grants', async () => {
    const calls = mockFetch((url, init) => {
      if (url.endsWith(`/pages/${PG}/grants`) && init.method === 'POST')
        return json({ access: access(), seq: 1 });
      if (url.endsWith(`/pages/${PG}/access`)) return json(access());
      if (url.endsWith(`/pages/${PG}`)) return json(page);
      if (url.includes('/users?'))
        return json({
          items: [
            {
              ...U2,
              id: '0193b6a0-0000-7000-8000-0000000000cc',
              name: '이디자',
              email: 'lee@sae-a.test',
              department: '디자인',
              title: null,
            },
          ],
        });
      if (url.includes('/groups?')) return json({ items: [] });
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      return json({ items: [] });
    });
    renderRoutes([{ path: '/', element: <ShareDialogHost /> }]);
    act(() => openShare(PG));
    const dlg = await screen.findByRole('dialog', { name: /공유/ });
    const role = await within(dlg).findByRole('combobox', { name: '줄 권한' });
    expect(within(role).getByRole('option', { name: '전체 권한' })).toBeDisabled();
    await userEvent.type(within(dlg).getByRole('combobox', { name: '사람·그룹 검색' }), '이');
    await userEvent.click(
      await within(dlg).findByRole('option', { name: /이디자/ }, { timeout: 3000 }),
    );
    await userEvent.selectOptions(role, 'comment');
    await userEvent.click(within(dlg).getByRole('button', { name: '초대' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith('/grants') && c.init.method === 'POST')).toBe(true),
    );
    const post = calls.find((c) => c.url.endsWith('/grants'))!;
    expect(JSON.parse(String(post.init.body))).toEqual({
      subjectType: 'user',
      subjectId: '0193b6a0-0000-7000-8000-0000000000cc',
      role: 'comment',
    });
  });

  it('PERM-03 상속 끄기: inherit-preview로 영향 수를 보여 준 뒤 확인하면 PUT /inherit', async () => {
    const calls = mockFetch((url, init) => {
      if (url.includes('/inherit-preview'))
        return json({ gainedViewers: 0, lostViewers: 4, copiedGrants: 2, approximate: false });
      if (url.endsWith('/inherit') && init.method === 'PUT')
        return json({ access: access(false), seq: 2 });
      if (url.endsWith(`/pages/${PG}/access`)) return json(access());
      if (url.endsWith(`/pages/${PG}`)) return json(page);
      if (url.endsWith('/bootstrap')) return json(BOOTSTRAP);
      return json({ items: [] });
    });
    renderRoutes([{ path: '/', element: <ShareDialogHost /> }]);
    act(() => openShare(PG));
    const dlg = await screen.findByRole('dialog', { name: /공유/ });
    await userEvent.click(await within(dlg).findByRole('switch', { name: '상위 권한 상속' }));
    const confirm = await screen.findByRole('dialog', { name: '상속을 끊을까요?' });
    expect(confirm).toHaveTextContent('4명');
    expect(confirm).toHaveTextContent('2개');
    expect(calls.some((c) => c.url.includes('inherit-preview?inherit=false'))).toBe(true);
    await userEvent.click(within(confirm).getByRole('button', { name: '바꾸기' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url.endsWith('/inherit') && c.init.method === 'PUT')).toBe(true),
    );
  });
});

describe('PERM-05 접근 요청', () => {
  it('PERM-05 404 화면에서 사유(200자)와 함께 요청 → 늘 같은 안내', async () => {
    const calls = mockFetch(
      () =>
        new Response(JSON.stringify({ accepted: true }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
    );
    renderRoutes([{ path: '/', element: <NotFoundPage canRequestAccess pageId={PG} /> }]);
    await userEvent.click(screen.getByRole('button', { name: '접근 요청' }));
    const dlg = await screen.findByRole('dialog', { name: '접근 요청' });
    const box = within(dlg).getByRole('textbox', { name: '요청 이유 (선택)' });
    expect(box).toHaveAttribute('maxLength', '200');
    await userEvent.type(box, '회의 자료 확인');
    await userEvent.click(within(dlg).getByRole('button', { name: '요청 보내기' }));
    expect(await screen.findByText(/요청을 보냈습니다/)).toBeInTheDocument();
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      pageId: PG,
      reason: '회의 자료 확인',
    });
  });
});

describe('SRCH-01 빠른 검색', () => {
  it('SRCH-01 입력 전 최근 방문, 입력하면 제목 검색(오프셋 강조), Enter 열기 · Ctrl+Enter 새 탭', async () => {
    const calls = mockFetch((url) => {
      const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
      return json({
        items: [
          {
            page: {
              id: PG,
              title: '주간 회의록',
              icon: null,
              kind: 'page',
              teamspace: { id: BOOTSTRAP.teamspaces[0]!.id, name: '생산관리', icon: null },
            },
            path: [],
            titleMatches: q ? [[3, 5]] : [],
          },
        ],
      });
    });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { router } = renderRoutes([
      { path: '/', element: <QuickSearch open onOpenChange={() => {}} /> },
      { path: '/p/:id', element: <p>페이지</p> },
    ]);
    const list = await screen.findByRole('listbox', { name: '최근 방문' });
    expect(await within(list).findByRole('option', { name: /주간 회의록/ })).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: '빠른 검색' }), '회의');
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes('q=%ED%9A%8C%EC%9D%98'))).toBe(true),
    );
    const results = await screen.findByRole('listbox', { name: '검색 결과' });
    await waitFor(() => expect(results.querySelector('mark')).toHaveTextContent('회의'));
    expect(within(results).getByRole('option', { name: /전체 검색에서 보기/ })).toBeInTheDocument();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(open).toHaveBeenCalledWith(expect.stringContaining(`/p/${PG}`), '_blank', 'noopener');
    open.mockRestore();
    void router;
  });

  it('SRCH-03 강조 오프셋은 [start, end)로 자르고 범위를 넘어도 안전하다', () => {
    renderRoutes([
      {
        path: '/',
        element: (
          <p data-testid="h">
            <Highlighted
              text="생산관리 주간 회의록"
              matches={[
                [5, 7],
                [8, 99],
              ]}
            />
          </p>
        ),
      },
    ]);
    const marks = screen.getByTestId('h').querySelectorAll('mark');
    expect([...marks].map((m) => m.textContent)).toEqual(['주간', '회의록']);
  });
});

describe('VER-03 버전 비교 · VRF-01 검증 배지', () => {
  it('VER-03 추가는 <ins>(밑줄), 삭제는 <del>(취소선), 블록 상태는 스크린리더 글자로', () => {
    renderRoutes([
      {
        path: '/',
        element: (
          <DiffView
            blocks={[
              {
                blockId: 'a',
                type: 'paragraph',
                status: 'changed',
                ops: [
                  { op: 'equal', text: '회의 ' },
                  { op: 'delete', text: '월요일' },
                  { op: 'insert', text: '화요일' },
                ],
              },
              {
                blockId: 'b',
                type: 'paragraph',
                status: 'added',
                ops: [{ op: 'insert', text: '새 문단' }],
              },
            ]}
          />
        ),
      },
    ]);
    expect(document.querySelector('del')).toHaveTextContent('월요일');
    expect(document.querySelector('ins')).toHaveTextContent('화요일');
    expect(screen.getByText('추가된 블록', { exact: false })).toBeInTheDocument();
  });

  it('VRF-01 배지 글자: 검증됨 · 검토 필요(만료) · 검증 후 수정됨', () => {
    const base = {
      verifiedBy: U2,
      verifiedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-06-10T00:00:00Z',
      modifiedAfter: false,
    };
    expect(verificationLabel({ ...base, status: 'verified' })).toMatch(/^검증됨 · 2027/);
    expect(verificationLabel({ ...base, status: 'expired' })).toBe('검토 필요 · 기한 지남');
    expect(verificationLabel({ ...base, status: 'verified', modifiedAfter: true })).toBe(
      '검증 후 수정됨',
    );
  });

  it('VRF-01 verification.changed 이벤트로 페이지 배지가 바로 바뀐다 (멱등)', async () => {
    const { applyEvent } = await import('../../realtime/handlers');
    const qc = new QueryClient();
    qc.setQueryData(qk.page(PG), page);
    const v = {
      status: 'verified',
      verifiedBy: U2,
      verifiedAt: '2026-12-10T00:00:00Z',
      expiresAt: null,
      modifiedAfter: false,
    };
    const ev = (seq: number) => ({
      t: 'ev' as const,
      seq,
      type: 'verification.changed',
      ws: PG,
      at: '2026-12-10T00:00:00Z',
      data: { pageId: PG, verification: v },
    });
    applyEvent(qc, ev(1));
    applyEvent(qc, ev(2));
    expect(
      (qc.getQueryData(qk.page(PG)) as typeof page & { verification: unknown }).verification,
    ).toEqual(v);
  });
});
