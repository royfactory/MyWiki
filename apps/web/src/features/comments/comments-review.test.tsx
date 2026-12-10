import type { PageDto, ThreadDto } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { qk } from '../../api/keys';
import { announce, setAnnouncerFormat, useAnnouncer } from '../../lib/announcer';
import { useSession } from '../../stores/session';
import { json, ME, mockFetch, renderRoutes } from '../../test-utils';
import { CommentBody } from './CommentBody';
import { ThreadCard } from './ThreadCard';

// M2 디자인 검토 H4·H5·M2·M7·L5, 보안 M-2

const PG = '0193b6a0-0000-7000-8000-000000000201';
const OTHER = '0193b6a0-0000-7000-8000-000000000202';
const GONE = '0193b6a0-0000-7000-8000-000000000203';
const BIN = '0193b6a0-0000-7000-8000-000000000204';
const TH = '0193b6a0-0000-7000-8000-000000000a01';
const user = { id: ME.id, name: ME.name, avatarUrl: null };

const page = {
  id: PG,
  allowedActions: ['page.read', 'comment.create', 'comment.resolve', 'comment.edit_own'],
} as unknown as PageDto;

const thread = (over: Partial<ThreadDto> = {}): ThreadDto =>
  ({
    id: TH,
    pageId: PG,
    kind: 'page',
    anchor: null,
    resolvedAt: null,
    resolvedBy: null,
    createdBy: user,
    createdAt: '2026-12-10T00:00:00Z',
    lastCommentAt: '2026-12-10T00:00:00Z',
    comments: [
      {
        id: '0193b6a0-0000-7000-8000-000000000c01',
        threadId: TH,
        pageId: PG,
        author: user,
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '첫 댓글' }] }],
        },
        bodyText: '첫 댓글',
        editedAt: null,
        deletedAt: null,
        createdAt: '2026-12-10T00:00:00Z',
      },
    ],
    ...over,
  }) as ThreadDto;

const at = (element: React.ReactNode, qc?: QueryClient) =>
  renderRoutes([{ path: '/', element }], '/', qc);

afterEach(() => useSession.setState({ status: 'loading', me: null }));

describe('M2 검토 H4·보안 M-2 댓글 속 페이지 멘션은 id로 지금 권한에 맞게', () => {
  it('H4 저장된 label 대신 resolve 결과: 볼 수 있음 = 지금 제목 링크, 없음 = "접근 권한 없는 페이지", 휴지통 = 취소선', async () => {
    const calls = mockFetch((url, init) => {
      if (url.endsWith('/pages/resolve')) {
        const ids = (JSON.parse(String(init.body)) as { ids: string[] }).ids;
        return json({
          items: ids.map((id) =>
            id === OTHER
              ? { id, state: 'visible', title: '바뀐 제목', icon: null, kind: 'page' }
              : { id, state: 'inaccessible' },
          ),
        });
      }
      return json({});
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // 댓글 REST 응답의 pageRefs로 이미 받은 것
    qc.setQueryData(qk.pageRef(BIN), {
      id: BIN,
      state: 'trashed',
      title: '지운 문서',
      icon: null,
      kind: 'page',
      canRestore: false,
    });
    const mention = (id: string) => ({
      type: 'mention' as const,
      attrs: { kind: 'page' as const, id, label: '옛 비밀 제목' },
    });
    at(
      <CommentBody
        doc={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [mention(OTHER), mention(GONE), mention(BIN)] }],
        }}
      />,
      qc,
    );
    expect(await screen.findByRole('link', { name: '바뀐 제목' })).toHaveAttribute(
      'href',
      `/p/${OTHER}`,
    );
    expect(await screen.findByText('접근 권한 없는 페이지')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /지운 문서/ })).toHaveClass('line-through');
    expect(screen.queryByText(/옛 비밀 제목/)).not.toBeInTheDocument();
    // 같은 틱의 두 id를 한 번에 묻는다 (BIN은 캐시)
    const r = calls.filter((c) => c.url.endsWith('/pages/resolve'));
    expect(r).toHaveLength(1);
    expect(JSON.parse(String(r[0]!.init.body)).ids.sort()).toEqual([OTHER, GONE].sort());
  });
});

describe('M2 검토 스레드 카드', () => {
  it('M7 열린 카드는 aria-current, M2 해결된 스레드는 "해결됨" 표시(흐리게 하지 않음)', () => {
    useSession.setState({ status: 'authed', me: ME });
    mockFetch(() => json({}));
    at(
      <>
        <ThreadCard page={page} thread={thread()} active />
        <ThreadCard
          page={page}
          thread={thread({
            id: '0193b6a0-0000-7000-8000-000000000a02',
            resolvedAt: '2026-12-10T01:00:00Z',
            resolvedBy: user,
          })}
        />
      </>,
    );
    const cards = screen.getAllByRole('article');
    expect(cards[0]).toHaveAttribute('aria-current', 'true');
    expect(cards[1]).not.toHaveAttribute('aria-current');
    expect(cards[1]).not.toHaveClass('opacity-80');
    expect(screen.getByText('해결됨')).toBeInTheDocument();
  });

  it('H5 답글 취소(Esc)하면 "답글 달기" 버튼으로 포커스가 돌아온다', async () => {
    useSession.setState({ status: 'authed', me: ME });
    mockFetch(() => json({}));
    at(<ThreadCard page={page} thread={thread()} />);
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: '답글 달기…' }));
    const box = await screen.findByRole('textbox', { name: '답글 입력' });
    await waitFor(() => expect(box).toHaveFocus());
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: '답글 달기…' })).toHaveFocus());
  });

  it('L5 댓글 삭제는 확인한 뒤에만', async () => {
    useSession.setState({ status: 'authed', me: ME });
    const calls = mockFetch(() => json({}));
    at(<ThreadCard page={page} thread={thread()} />);
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: '댓글 메뉴' }));
    await u.click(await screen.findByRole('menuitem', { name: '삭제' }));
    const dlg = await screen.findByRole('dialog', { name: '댓글을 삭제할까요?' });
    expect(calls.some((c) => c.init.method === 'DELETE')).toBe(false);
    await u.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(dlg).not.toBeInTheDocument());
    expect(calls.some((c) => c.init.method === 'DELETE')).toBe(false);
  });
});

describe('M2 검토 M4 새 댓글·알림 안내', () => {
  it('M4 짧은 시간에 여러 번 오면 묶어서 한 번 읽는다', () => {
    vi.useFakeTimers();
    setAnnouncerFormat(({ comment, notification }) => `댓글 ${comment} 알림 ${notification}`);
    act(() => {
      announce('comment');
      announce('comment');
      announce('notification');
    });
    expect(useAnnouncer.getState().text).toBe('');
    act(() => vi.advanceTimersByTime(1600));
    expect(useAnnouncer.getState().text).toBe('댓글 2 알림 1');
    vi.useRealTimers();
  });
});
