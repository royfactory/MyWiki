// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { jsonToYDoc } from '../ydoc.js';
import { toCommentDoc } from './CommentEditor.js';
import { LibroEditor } from './LibroEditor.js';
import { formatMentionDate, toItems } from './menus/MentionSuggest.js';
import {
  commentsKey,
  createInlineAnchor,
  resolveAnchor,
  setCommentMarks,
} from './plugins/comments.js';
import { testServices } from './test-services.test-util.js';

beforeAll(() => {
  Range.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => cleanup());

async function collabEditor(text: string) {
  const doc = jsonToYDoc({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        attrs: { blockId: '01JF0000000000000000000001' },
        content: [{ type: 'text', text }],
      },
    ],
  });
  let ed: Editor | null = null;
  render(
    <LibroEditor
      services={testServices()}
      ariaLabel="본문"
      collab={{ document: doc }}
      onReady={(e) => (ed = e)}
    />,
  );
  await waitFor(() => expect(ed).not.toBeNull());
  await waitFor(() => expect((ed as unknown as Editor).getText()).toContain(text));
  return ed as unknown as Editor;
}

describe('CMT-01 인라인 댓글 위치 (Yjs RelativePosition)', () => {
  it('CMT-01 선택으로 위치를 만들고, 앞에 글자가 들어와도 같은 원문을 가리킨다', async () => {
    const editor = await collabEditor('회의 결과를 정리합니다');
    act(() => editor.commands.setTextSelection({ from: 4, to: 6 }));
    const anchor = createInlineAnchor(editor)!;
    expect(anchor).toMatchObject({ blockId: '01JF0000000000000000000001', quote: '결과' });
    expect(anchor.start).toMatch(/^[A-Za-z0-9+/]+=*$/);
    act(() => {
      editor.commands.insertContentAt(1, '오늘 ');
    });
    const r = resolveAnchor(editor.state, anchor)!;
    expect(editor.state.doc.textBetween(r.from, r.to)).toBe('결과');
  });

  it('CMT-01 원문을 지우면 풀리지 않는다(원문이 삭제됨)', async () => {
    const editor = await collabEditor('지울 문장입니다');
    act(() => editor.commands.setTextSelection({ from: 1, to: 3 }));
    const anchor = createInlineAnchor(editor)!;
    act(() => {
      editor.commands.deleteRange({ from: 1, to: editor.state.doc.content.size - 1 });
    });
    expect(resolveAnchor(editor.state, anchor)).toBeNull();
  });

  it('CMT-01 스레드를 넘기면 범위를 강조하고 열린 스레드는 active', async () => {
    const editor = await collabEditor('강조할 원문');
    act(() => editor.commands.setTextSelection({ from: 1, to: 4 }));
    const anchor = createInlineAnchor(editor)!;
    act(() => setCommentMarks(editor, [{ id: 't1', kind: 'inline', anchor }], 't1'));
    const el = editor.view.dom.querySelector('.libro-comment');
    expect(el).toHaveTextContent('강조할');
    expect(el).toHaveClass('libro-comment-active');
    expect(el).toHaveAttribute('data-thread-id', 't1');
    act(() =>
      setCommentMarks(editor, [{ id: 't1', kind: 'inline', anchor, resolved: true }], null),
    );
    expect(commentsKey.getState(editor.state)!.deco.find().length).toBe(0);
  });

  it('공동 편집 연결 전(Yjs 없음)에는 위치를 만들지 않는다', async () => {
    let ed: Editor | null = null;
    render(
      <LibroEditor
        services={testServices()}
        ariaLabel="x"
        content={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abc' }] }],
        }}
        onReady={(e) => (ed = e)}
      />,
    );
    await waitFor(() => expect(ed).not.toBeNull());
    act(() => ed!.commands.setTextSelection({ from: 1, to: 3 }));
    expect(createInlineAnchor(ed!)).toBeNull();
  });
});

describe('LINK-01~03 멘션 자동완성', () => {
  const r = {
    users: [
      {
        id: '0193b6a0-0000-7000-8000-0000000000aa',
        name: '박민수',
        avatarUrl: null,
        department: '생산관리팀',
        canView: false,
      },
    ],
    pages: [
      {
        id: '0193b6a0-0000-7000-8000-000000000201',
        title: '주간 회의록',
        icon: { type: 'emoji' as const, value: '📝' },
        kind: 'page' as const,
        teamspace: { id: '0193b6a0-0000-7000-8000-000000000101', name: '생산관리', icon: null },
      },
    ],
    dates: [{ date: '2026-12-11', kind: 'tomorrow' as const }],
  };
  it('LINK-01 사람·페이지·날짜를 그룹 순서로, 볼 수 없는 사람 표시(canView)', () => {
    const items = toItems(r, { users: true, pages: true, dates: true });
    expect(items.map((i) => i.type)).toEqual(['user', 'page', 'date']);
    expect(items[0]).toMatchObject({ canView: false, department: '생산관리팀' });
    expect(toItems(r, { users: false, pages: true, dates: false }).map((i) => i.type)).toEqual([
      'page',
    ]);
  });
  it('LINK-03 날짜는 사용자 언어로 (시간대에 따라 하루가 밀리지 않음)', () => {
    expect(formatMentionDate('2026-12-11', 'ko')).toBe('2026. 12. 11.');
    expect(formatMentionDate('2026-12-11', 'en')).toBe('Dec 11, 2026');
  });
});

describe('CMT-01 댓글 본문(CommentDoc)', () => {
  it('굵게·기울임·코드·링크·멘션만, 허용 밖 링크·날짜 멘션은 글자로, 앞뒤 빈 문단 제거', () => {
    const doc = toCommentDoc({
      type: 'doc',
      content: [
        { type: 'paragraph' },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
            {
              type: 'text',
              text: '나쁜',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
            {
              type: 'mention',
              attrs: { kind: 'user', id: '0193b6a0-0000-7000-8000-0000000000aa', label: '박민수' },
            },
            { type: 'mention', attrs: { kind: 'date', date: '2026-12-11' } },
          ],
        },
        { type: 'paragraph' },
      ],
    })!;
    expect(doc.content).toHaveLength(1);
    expect(doc.content[0]!.content).toEqual([
      { type: 'text', text: '굵게', marks: [{ type: 'bold' }] },
      { type: 'text', text: '나쁜' },
      {
        type: 'mention',
        attrs: { kind: 'user', id: '0193b6a0-0000-7000-8000-0000000000aa', label: '박민수' },
      },
      { type: 'text', text: '2026-12-11' },
    ]);
    expect(toCommentDoc({ type: 'doc', content: [{ type: 'paragraph' }] })).toBeNull();
  });
});
