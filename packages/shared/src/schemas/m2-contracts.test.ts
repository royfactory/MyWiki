import { describe, expect, it } from 'vitest';
import { EVENT_CATALOG } from '../events/catalog.js';
import {
  CommentDoc,
  CreateCommentBody,
  InlineAnchor,
  isAllowedCommentHref,
  sanitizeCommentDoc,
} from './comment.js';
import { MentionSuggestQuery } from './mention.js';
import { NotificationListQuery, ReadNotificationsBody } from './notification.js';

const U = '0193a1b2-0000-7000-8000-000000000001';

describe('CMT-03 댓글 본문 작은 스키마', () => {
  it('CMT-03 굵게·기울임·코드·링크·멘션만, 표·이미지 노드는 거부', () => {
    const ok = CommentDoc.safeParse({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
            { type: 'mention', attrs: { kind: 'user', id: U } },
          ],
        },
      ],
    });
    expect(ok.success).toBe(true);
    expect(CommentDoc.safeParse({ type: 'doc', content: [{ type: 'image' }] }).success).toBe(false);
    expect(CommentDoc.safeParse({ type: 'doc', content: [] }).success).toBe(false);
  });
  it('CMT-03 정화: javascript: 링크 마크는 떼고 평문·멘션을 뽑는다', () => {
    const r = sanitizeCommentDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: '보기',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
            { type: 'mention', attrs: { kind: 'user', id: U.toUpperCase(), label: '최지원' } },
          ],
        },
      ],
    });
    expect(r.doc.content[0]!.content![0]).toEqual({ type: 'text', text: '보기' });
    expect(r.text).toBe('보기@최지원');
    expect(r.mentions.users).toEqual([U]);
    expect(isAllowedCommentHref('https://sae-a.com/x')).toBe(true);
    expect(isAllowedCommentHref('/p/abc')).toBe(true);
    expect(isAllowedCommentHref('//evil.com')).toBe(false);
  });
});

describe('CMT-01 anchor', () => {
  it('CMT-01 인라인 anchor는 blockId·start·end(base64)·quote', () => {
    expect(
      InlineAnchor.safeParse({ blockId: 'B', start: 'AQID', end: 'AQID', quote: '원문' }).success,
    ).toBe(true);
    expect(
      InlineAnchor.safeParse({ blockId: 'B', start: 'not base64!', end: 'AQID', quote: '' })
        .success,
    ).toBe(false);
    expect(
      CreateCommentBody.safeParse({
        kind: 'inline',
        body: { type: 'doc', content: [{ type: 'paragraph' }] },
      }).success,
    ).toBe(false);
    expect(
      CreateCommentBody.safeParse({
        threadId: U,
        body: { type: 'doc', content: [{ type: 'paragraph' }] },
      }).success,
    ).toBe(true);
  });
});

describe('NOTI·LINK 계약', () => {
  it('NOTI-01 목록·읽음 요청', () => {
    expect(NotificationListQuery.parse({})).toEqual({ limit: 30, unread: false });
    expect(ReadNotificationsBody.safeParse({ all: true }).success).toBe(true);
    expect(ReadNotificationsBody.safeParse({ ids: [] }).success).toBe(false);
  });
  it('LINK-01 멘션 제안 쿼리 기본값', () => {
    expect(MentionSuggestQuery.parse({})).toEqual({ q: '', limit: 8 });
  });
  it('RT-01 comment·thread·notification 이벤트는 등록돼 있고 받는 사람 규칙이 있다', () => {
    expect(EVENT_CATALOG['comment.created'].audience).toBe('subscribers');
    expect(EVENT_CATALOG['thread.resolved'].audience).toBe('subscribers');
    expect(EVENT_CATALOG['notification.created'].audience).toBe('users');
  });
});
