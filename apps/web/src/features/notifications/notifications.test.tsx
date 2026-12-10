import type { NotificationDto } from '@libro/shared';
import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { upsertComment } from '../../api/comments';
import { qk } from '../../api/keys';
import { applyEvent } from '../../realtime/handlers';
import { CommentBody } from '../comments/CommentBody';
import { actorsText, notificationText } from './NotificationList';

const u = (n: number, name: string) => ({
  id: `0193b6a0-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`,
  name,
  avatarUrl: null,
});
const noti = (over: Partial<NotificationDto>): NotificationDto => ({
  id: '0193b6a0-0000-7000-8000-000000000901',
  type: 'mention',
  accessible: true,
  pageState: null,
  pageId: null,
  page: null,
  threadId: null,
  commentId: null,
  actors: [u(1, '김세아')],
  actorCount: 1,
  data: {},
  readAt: null,
  createdAt: '2026-12-10T00:00:00Z',
  updatedAt: '2026-12-10T00:00:00Z',
  ...over,
});

describe('NOTI-01 알림 문구 (type + data + actors)', () => {
  it('NOTI-01 행위자 묶음: 1명 · 2명 · N명', () => {
    expect(actorsText({ actors: [u(1, '김세아')], actorCount: 1 })).toBe('김세아');
    expect(actorsText({ actors: [u(1, '김세아'), u(2, '박민수')], actorCount: 2 })).toBe(
      '김세아, 박민수',
    );
    expect(actorsText({ actors: [u(1, '김세아'), u(2, '박민수')], actorCount: 5 })).toBe(
      '김세아 외 4명',
    );
  });
  it('NOTI-01 종류별 문구', () => {
    expect(notificationText(noti({}))).toBe('김세아님이 나를 멘션했습니다');
    expect(notificationText(noti({ type: 'comment_reply' }))).toBe('김세아님이 답글을 남겼습니다');
    expect(
      notificationText(noti({ type: 'comment_on_followed', data: { event: 'resolved' } })),
    ).toContain('해결');
    expect(
      notificationText(noti({ type: 'access_decided', data: { decision: 'denied' } })),
    ).toContain('거절');
  });
});

const TH = '0193b6a0-0000-7000-8000-000000000a01';
const PG = '0193b6a0-0000-7000-8000-000000000201';
const comment = (id: string, text: string, createdAt: string) => ({
  id,
  threadId: TH,
  pageId: PG,
  author: u(1, '김세아'),
  body: {
    type: 'doc' as const,
    content: [{ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] }],
  },
  bodyText: text,
  editedAt: null,
  deletedAt: null,
  createdAt,
});
const thread = (comments: ReturnType<typeof comment>[]) => ({
  id: TH,
  pageId: PG,
  kind: 'page' as const,
  anchor: null,
  resolvedAt: null,
  resolvedBy: null,
  createdBy: u(1, '김세아'),
  createdAt: '2026-12-10T00:00:00Z',
  lastCommentAt: '2026-12-10T00:00:00Z',
  comments,
});

describe('CMT-03 댓글 실시간 반영 (멱등)', () => {
  it('CMT-03 comment.created 두 번 받아도 하나, updated는 바꿔 끼움, thread.resolved 반영', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.comments(PG), [
      thread([comment('0193b6a0-0000-7000-8000-000000000c01', '첫 댓글', '2026-12-10T00:00:00Z')]),
    ]);
    const reply = comment('0193b6a0-0000-7000-8000-000000000c02', '답글', '2026-12-10T00:01:00Z');
    const ev = (type: string, data: unknown, seq: number) => ({
      t: 'ev' as const,
      seq,
      type,
      ws: PG,
      at: '2026-12-10T00:00:00Z',
      data,
    });
    applyEvent(qc, ev('comment.created', { pageId: PG, threadId: TH, comment: reply }, 1));
    applyEvent(qc, ev('comment.created', { pageId: PG, threadId: TH, comment: reply }, 2));
    const list = () => qc.getQueryData<ReturnType<typeof thread>[]>(qk.comments(PG))!;
    expect(list()[0]!.comments.map((c) => c.bodyText)).toEqual(['첫 댓글', '답글']);
    applyEvent(
      qc,
      ev(
        'comment.updated',
        {
          pageId: PG,
          threadId: TH,
          comment: { ...reply, bodyText: '고친 답글', editedAt: '2026-12-10T00:02:00Z' },
        },
        3,
      ),
    );
    expect(list()[0]!.comments[1]!.bodyText).toBe('고친 답글');
    applyEvent(
      qc,
      ev(
        'thread.resolved',
        { pageId: PG, thread: { ...list()[0]!, resolvedAt: '2026-12-10T00:03:00Z' } },
        4,
      ),
    );
    expect(list()[0]!.resolvedAt).not.toBeNull();
    upsertComment(qc, reply);
    expect(list()[0]!.comments).toHaveLength(2);
  });
});

describe('CMT-01 댓글 본문 렌더', () => {
  it('굵게·링크·멘션을 요소로 그린다(HTML 문자열 없음), 허용 밖 링크는 링크가 아니다', () => {
    render(
      <MemoryRouter>
        <CommentBody
          doc={{
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
                  {
                    type: 'text',
                    text: '사이트',
                    marks: [{ type: 'link', attrs: { href: 'https://sae-a.com' } }],
                  },
                  {
                    type: 'text',
                    text: '나쁜',
                    marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                  },
                  { type: 'mention', attrs: { kind: 'user', id: u(2, 'x').id, label: '박민수' } },
                ],
              },
            ],
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('굵게').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: '사이트' })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow',
    );
    expect(screen.queryByRole('link', { name: '나쁜' })).not.toBeInTheDocument();
    expect(screen.getByText('@박민수')).toBeInTheDocument();
  });
});
