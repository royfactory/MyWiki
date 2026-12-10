import type { BacklinksResponse, PageDto, ResolvedPage } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { qk } from '../../api/keys';
import { applyEvent } from '../../realtime/handlers';
import { renderRoutes } from '../../test-utils';
import { CollabBanners } from '../pages/CollabBanners';
import type { CollabState } from '../pages/useCollab';

// QA6 웹 버그: PAGE-02 멘션·백링크 제목 실시간 · COL-03 보기로 내려간 오프라인 글 안내

const T = '0193b6a0-0000-7000-8000-000000000301';
const R = '0193b6a0-0000-7000-8000-000000000302';
const OTHER = '0193b6a0-0000-7000-8000-000000000303';
const TS = { id: '0193b6a0-0000-7000-8000-000000000101', name: '생산관리', icon: null };

afterEach(() => vi.restoreAllMocks());

describe('PAGE-02 제목·아이콘 변경이 멘션·백링크에 실시간 (QA6)', () => {
  it('PAGE-02 page.updated → pageRef 캐시(멘션·페이지 링크·댓글 시드)와 열린 모든 backlinks의 그 항목을 고친다 (두 번 받아도 같다)', () => {
    const qc = new QueryClient();
    qc.setQueryData<ResolvedPage>(qk.pageRef(T), {
      id: T,
      state: 'visible',
      title: '옛 제목',
      icon: null,
      kind: 'page',
    });
    qc.setQueryData<ResolvedPage>(qk.pageRef(OTHER), { id: OTHER, state: 'inaccessible' });
    const back = (title: string): BacklinksResponse => ({
      total: 1,
      items: [
        {
          page: { id: T, title, icon: null, kind: 'page', teamspace: TS },
          path: [],
          snippets: [{ blockId: 'b1', text: '참조' }],
        },
      ],
    });
    // R 페이지 화면의 "이 페이지를 언급한 곳" 목록에 T가 언급한 쪽으로 있다
    qc.setQueryData(qk.backlinks(R), back('옛 제목'));
    qc.setQueryData(qk.backlinks(OTHER), { total: 0, items: [] });
    const ev = {
      seq: 1,
      type: 'page.updated',
      data: {
        pageId: T,
        changes: { title: '새 제목', icon: { type: 'emoji', value: '📌' } },
      },
    } as unknown as Parameters<typeof applyEvent>[1];
    applyEvent(qc, ev);
    applyEvent(qc, ev);
    expect(qc.getQueryData(qk.pageRef(T))).toMatchObject({
      title: '새 제목',
      icon: { type: 'emoji', value: '📌' },
      state: 'visible',
    });
    expect(qc.getQueryData(qk.pageRef(OTHER))).toEqual({ id: OTHER, state: 'inaccessible' });
    const b = qc.getQueryData<BacklinksResponse>(qk.backlinks(R))!;
    expect(b.items[0]!.page.title).toBe('새 제목');
    expect(b.items[0]!.page.icon).toEqual({ type: 'emoji', value: '📌' });
    expect(b.items[0]!.snippets).toEqual([{ blockId: 'b1', text: '참조' }]);
    expect(qc.getQueryData(qk.backlinks(OTHER))).toEqual({ total: 0, items: [] });
    // 볼 수 없는 페이지의 pageRef는 제목을 새로 만들지 않는다
    expect(qc.getQueryData<PageDto>(qk.page(T))).toBeUndefined();
  });
});

const STATE: CollabState = {
  status: 'connected',
  offline: false,
  synced: true,
  localReady: true,
  unsynced: 0,
  readOnly: true,
  forbidden: false,
  large: false,
  tooLarge: false,
  tooManyConnections: false,
  unmerged: null,
  expiredLocal: null,
  peers: [],
  restored: null,
} as CollabState;

describe('COL-03 오프라인 중 보기로 내려감 (QA6)', () => {
  it('COL-03 "권한이 바뀌어…" 경고와 "내용 복사"는 오프라인 글(서버 문서 아님)을 복사한다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const copyDoc = vi.fn(() => '서버 문서');
    renderRoutes([
      {
        path: '/',
        element: (
          <CollabBanners
            pageId={T}
            state={{ ...STATE, unmerged: '보기로 내려간 오프라인 글' }}
            editable
            copyDoc={copyDoc}
            onDismiss={() => {}}
          />
        ),
      },
    ]);
    const alert = screen
      .getAllByRole('alert')
      .find((a) =>
        a.textContent?.includes('권한이 바뀌어 이 기기에서 한 변경을 저장하지 못했습니다'),
      )!;
    expect(alert).toBeTruthy();
    // 복사 버튼은 하나(경고 쪽)만 — 읽기 전용 안내의 서버 문서 복사와 헷갈리지 않게
    expect(screen.getAllByRole('button', { name: '내용 복사' })).toHaveLength(1);
    await userEvent.click(within(alert).getByRole('button', { name: '내용 복사' }));
    expect(writeText).toHaveBeenCalledWith('보기로 내려간 오프라인 글');
    expect(copyDoc).not.toHaveBeenCalled();
    expect(screen.getByText(/보기 권한으로 바뀌어/)).toBeInTheDocument();
  });
});
