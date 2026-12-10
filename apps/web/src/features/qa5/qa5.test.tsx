import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyProfileLanguage, LANGUAGE, LANGUAGE_KEY, resolveLanguage } from '../../i18n';
import { useSession } from '../../stores/session';
import { BOOTSTRAP, json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { IconPicker } from '../pages/PageHeader';
import { PageActivity, activityText } from '../pages/PageActivity';
import { PageIconGlyph } from '../pages/PageIconGlyph';
import { QuickSearch } from '../search/QuickSearch';

// QA5 웹 공백: PAGE-02 이미지 아이콘 · SRCH-01 빠른 검색 선택 · UX-02 프로필 언어 · VRF-01 활동 기록

const files = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  fileUrl: vi.fn(async (id: string) => `/code/ports/5280/api/v1/files/${id}/raw?sig=s&exp=1`),
}));
vi.mock('../../api/files', () => files);

const PG = '0193b6a0-0000-7000-8000-000000000201';
const FILE = '0193b6a0-0000-7000-8000-00000000f001';
const U2 = { id: '0193b6a0-0000-7000-8000-0000000000bb', name: '박민수', avatarUrl: null };

beforeEach(() => useSession.setState({ status: 'authed', me: ME }));
afterEach(() => {
  useSession.setState({ status: 'loading', me: null });
  vi.clearAllMocks();
});

const hit = (n: number) => ({
  page: {
    id: `0193b6a0-0000-7000-8000-0000000003${String(n).padStart(2, '0')}`,
    title: `회의록 ${n}`,
    icon: null,
    kind: 'page',
    teamspace: { id: BOOTSTRAP.teamspaces[0]!.id, name: '생산관리', icon: null },
  },
  path: [],
  titleMatches: [],
});

describe('SRCH-01 빠른 검색 선택 (QA5)', () => {
  it('SRCH-01 결과 목록이 바뀌면 선택이 첫 행으로 돌아가고, 줄어든 목록에서 범위 밖 번호가 남지 않는다', async () => {
    mockFetch((url) => {
      const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
      if (!q) return json({ items: [hit(1), hit(2), hit(3)] });
      return json({ items: q.length > 2 ? [hit(9)] : [hit(4), hit(5), hit(6)] });
    });
    renderRoutes([{ path: '/', element: <QuickSearch open onOpenChange={() => {}} /> }]);
    const box = screen.getByRole('combobox', { name: '빠른 검색' });
    await screen.findByRole('option', { name: /회의록 3/ });
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('option', { name: /회의록 3/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.type(box, '회의');
    await screen.findByRole('option', { name: /회의록 6/ });
    expect(screen.getByRole('option', { name: /회의록 4/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    // 4개(3 + 전체 검색) 중 마지막 → 결과가 1개로 줄면 첫 행
    await userEvent.type(box, '록');
    const only = await screen.findByRole('option', { name: /회의록 9/ });
    await waitFor(() => expect(only).toHaveAttribute('aria-selected', 'true'));
    const active = box.getAttribute('aria-activedescendant');
    expect(active && document.getElementById(active)).toBe(only);
  });

  it('SRCH-01 마우스가 움직이지 않으면(mouseenter만) 선택을 바꾸지 않고, pointermove일 때만 바꾼다', async () => {
    mockFetch(() => json({ items: [hit(1), hit(2)] }));
    renderRoutes([{ path: '/', element: <QuickSearch open onOpenChange={() => {}} /> }]);
    const second = await screen.findByRole('option', { name: /회의록 2/ });
    fireEvent.mouseEnter(second);
    fireEvent.mouseOver(second);
    expect(screen.getByRole('option', { name: /회의록 1/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.pointerMove(second);
    expect(second).toHaveAttribute('aria-selected', 'true');
  });
});

describe('VRF-01 페이지 활동 기록', () => {
  const item = (id: string, action: string, data: object = {}, actor: object | null = U2) => ({
    id: `0193b6a0-0000-7000-8000-0000000a${id.padStart(4, '0')}`,
    action,
    actor,
    createdAt: '2026-12-10T01:30:00.000Z',
    data,
  });

  it('VRF-01 검증·해제·잠금·이동·권한·휴지통 문구, 행위자, 사용자 시간대 시각, 더 보기, 빈 상태', async () => {
    const calls = mockFetch((url) =>
      url.includes('cursor=')
        ? json({ items: [item('3', 'page.exported', { kind: 'pdf' }, null)], nextCursor: null })
        : json({
            items: [
              item('1', 'page.verified', { months: 6 }),
              item('2', 'page.moved', {
                from: { parentId: null, title: null, hidden: false },
                to: { parentId: PG, title: '제품 매뉴얼', hidden: false },
              }),
            ],
            nextCursor: 'c1',
          }),
    );
    renderRoutes([{ path: '/', element: <PageActivity pageId={PG} /> }]);
    const section = await screen.findByRole('region', { name: '활동' });
    expect(
      await within(section).findByText('검증됨으로 표시했습니다 · 6개월마다 검토'),
    ).toBeInTheDocument();
    expect(
      within(section).getByText('맨 위에서 ‘제품 매뉴얼’(으)로 옮겼습니다'),
    ).toBeInTheDocument();
    expect(within(section).getAllByText('박민수').length).toBeGreaterThan(0);
    // Asia/Seoul: 01:30Z → 오전 10:30
    expect(within(section).getAllByText(/10:30/).length).toBe(2);
    expect(calls[0]!.url).toContain(`/pages/${PG}/activity?limit=20`);
    await userEvent.click(within(section).getByRole('button', { name: '더 보기' }));
    const pdf = await within(section).findByText('PDF(으)로 내보냈습니다');
    expect(within(section).queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    // 사라진 "더 보기" 대신 새 행으로 포커스
    await waitFor(() => expect(pdf.closest('li')).toHaveFocus());
    expect(within(pdf.closest('li')!).getByText('알 수 없음')).toBeInTheDocument();
  });

  it('VRF-01 빈 상태', async () => {
    mockFetch(() => json({ items: [], nextCursor: null }));
    renderRoutes([{ path: '/', element: <PageActivity pageId={PG} /> }]);
    expect(await screen.findByText('아직 기록된 활동이 없습니다')).toBeInTheDocument();
  });

  it('VRF-01 종류별 문구 (권한·상속·볼 수 없는 위치)', () => {
    const f = (action: string, data: object) =>
      activityText(item('9', action, data) as Parameters<typeof activityText>[0]);
    expect(f('page.unverified', {})).toBe('검증을 해제했습니다');
    expect(f('page.locked', {})).toBe('페이지를 잠갔습니다');
    expect(
      f('page.grant_changed', {
        role: 'edit',
        fromRole: 'view',
        subject: { type: 'user', id: U2.id, name: '박민수' },
      }),
    ).toBe('박민수의 권한을 보기에서 편집(으)로 바꿨습니다');
    expect(f('page.inherit_changed', { inherit: false, copied: 2 })).toContain('부여 2개 복사');
    expect(
      f('page.moved', {
        from: { parentId: null, title: null, hidden: true },
        to: { parentId: null, title: null, hidden: false },
        acrossTeamspaces: true,
      }),
    ).toBe('볼 수 없는 위치에서 맨 위(으)로 옮겼습니다 (다른 팀스페이스로)');
    expect(f('page.trashed', {})).toBe('휴지통으로 옮겼습니다');
    expect(f('page.restored', {})).toBe('휴지통에서 복원했습니다');
    expect(f('page.imported', { kind: 'markdown', mode: 'append' })).toBe(
      'Markdown 파일을 가져왔습니다',
    );
  });
});

describe('UX-02 화면 언어 = 서버 프로필', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  it('UX-02 프로필 언어가 지금과 다르면 캐시에 적고 한 번만 다시 불러온다, 같으면 그대로', () => {
    expect(LANGUAGE).toBe('ko');
    const reload = vi.fn();
    expect(applyProfileLanguage('ko', reload)).toBe(false);
    expect(applyProfileLanguage('en', reload)).toBe(true);
    expect(localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(reload).toHaveBeenCalledTimes(1);
    // 저장소가 바뀌지 않는 환경에서 무한히 다시 부르지 않는다
    expect(applyProfileLanguage('en', reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('UX-02 프로필 언어가 없으면(자동) 브라우저 언어', () => {
    const spy = vi.spyOn(navigator, 'language', 'get');
    spy.mockReturnValue('en-GB');
    expect(resolveLanguage(null)).toBe('en');
    spy.mockReturnValue('ko-KR');
    expect(resolveLanguage(null)).toBe('ko');
    expect(resolveLanguage('en')).toBe('en');
    spy.mockRestore();
  });
});

describe('PAGE-02 이미지 아이콘', () => {
  it('PAGE-02 "이미지 올리기" 탭: 이미지만 받고, 올리면 {type:file, fileId}로 고른다', async () => {
    files.uploadFile.mockResolvedValue({ id: FILE });
    const onPick = vi.fn();
    renderRoutes([
      { path: '/', element: <IconPicker pageId={PG} onPick={onPick} onRemove={() => {}} /> },
    ]);
    expect(screen.getByRole('button', { name: '아이콘 없애기' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: '이미지 올리기' }));
    const area = screen.getByRole('button', { name: '이미지 붙여넣기 또는 끌어 놓기' });
    const txt = new File(['x'], 'a.txt', { type: 'text/plain' });
    fireEvent.drop(area, { dataTransfer: { files: [txt] } });
    expect(await screen.findByText('이미지 파일만 아이콘으로 쓸 수 있습니다')).toBeInTheDocument();
    expect(files.uploadFile).not.toHaveBeenCalled();
    const png = new File(['x'], 'logo.png', { type: 'image/png' });
    fireEvent.paste(area, { clipboardData: { files: [png] } });
    await waitFor(() => expect(onPick).toHaveBeenCalledWith({ type: 'file', fileId: FILE }));
    expect(files.uploadFile.mock.calls[0]![0]).toBe(PG);
    expect(files.uploadFile.mock.calls[0]![1]).toBe(png);
  });

  it('PAGE-02 파일 아이콘은 서명 URL로 정사각 이미지', async () => {
    renderRoutes([
      {
        path: '/',
        element: (
          <div data-testid="box">
            <PageIconGlyph icon={{ type: 'file', fileId: FILE }} size={72} />
          </div>
        ),
      },
    ]);
    await waitFor(() =>
      expect(screen.getByTestId('box').querySelector('img')).toHaveAttribute(
        'src',
        `/code/ports/5280/api/v1/files/${FILE}/raw?sig=s&exp=1`,
      ),
    );
    const img = screen.getByTestId('box').querySelector('img')!;
    expect(img).toHaveClass('object-cover');
    expect(img.style.width).toBe('72px');
    expect(img.style.height).toBe('72px');
    expect(files.fileUrl).toHaveBeenCalledWith(FILE, 'thumb400');
  });
});
