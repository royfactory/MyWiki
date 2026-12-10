// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { jsonToYDoc } from '../ydoc.js';
import { CommentEditor } from './CommentEditor.js';
import { LibroEditor } from './LibroEditor.js';
import { MENTION_KEY } from './menus/MentionSuggest.js';
import { createInlineAnchor, setCommentMarks } from './plugins/comments.js';
import { testServices } from './test-services.test-util.js';

// M2 디자인 검토 H1·H2·H3 회귀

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

const users = {
  users: [
    {
      id: '0193b6a0-0000-7000-8000-0000000000aa',
      name: '박민수',
      avatarUrl: null,
      department: '생산관리팀',
      canView: true,
    },
  ],
  pages: [],
  dates: [],
};

function pmView() {
  const el = screen.getByRole('textbox', { name: '댓글 입력' });
  return (el as unknown as { editor: Editor }).editor.view;
}

describe('M2 검토 H1·H2 댓글 작성창', () => {
  it('H1 멘션 목록이 열려 있으면 Enter는 보내지 않고 Esc는 작성창을 닫지 않는다', async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
      <CommentEditor
        lang="ko"
        ariaLabel="댓글 입력"
        suggest={async () => users}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );
    const box = screen.getByRole('textbox', { name: '댓글 입력' });
    const view = pmView()!;
    act(() => {
      view.focus();
      view.dispatch(view.state.tr.insertText('@박'));
    });
    await waitFor(() =>
      expect((MENTION_KEY.getState(view.state) as { active?: boolean }).active).toBe(true),
    );
    const open = () => (MENTION_KEY.getState(view.state) as { active?: boolean }).active;
    // Enter = 목록에서 고르기 (보내지 않음)
    await waitFor(() => expect(screen.getByRole('option', { name: /박민수/ })).toBeInTheDocument());
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(JSON.stringify(view.state.doc.toJSON())).toContain('박민수');
    // 다시 열고 Esc = 목록만 닫기 (작성창은 그대로)
    act(() => view.dispatch(view.state.tr.insertText(' @박')));
    await waitFor(() => expect(open()).toBe(true));
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
    expect(open()).toBeFalsy();
  });

  it('H2 보내기에 실패하면 내용을 지우지 않고, 보내는 중에는 두 번 보내지 않는다(aria-busy)', async () => {
    let reject!: (e: Error) => void;
    const onSubmit = vi.fn(() => new Promise<void>((_, r) => (reject = r)));
    const { container } = render(
      <CommentEditor lang="ko" ariaLabel="댓글 입력" submitLabel="보내기" onSubmit={onSubmit} />,
    );
    const view = pmView()!;
    act(() => view.dispatch(view.state.tr.insertText('남길 말')));
    const send = screen.getByRole('button', { name: '보내기' });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).not.toBeNull());
    await act(async () => reject(new Error('net')));
    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull());
    expect(view.state.doc.textContent).toBe('남길 말');
  });
});

describe('M2 검토 H3 강조 누르면 스레드 열기', () => {
  async function setup() {
    const onOpenThread = vi.fn();
    const doc = jsonToYDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000001' },
          content: [{ type: 'text', text: '댓글 단 원문입니다' }],
        },
      ],
    });
    let ed: Editor | null = null;
    render(
      <LibroEditor
        services={testServices({ onOpenThread })}
        ariaLabel="본문"
        collab={{ document: doc }}
        onReady={(e) => (ed = e)}
      />,
    );
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await waitFor(() => expect(editor.getText()).toContain('원문'));
    act(() => editor.commands.setTextSelection({ from: 1, to: 6 }));
    const anchor = createInlineAnchor(editor)!;
    act(() => setCommentMarks(editor, [{ id: 't1', kind: 'inline', anchor }], null));
    return { editor, onOpenThread };
  }

  it('H3 인라인 강조를 누르면 그 스레드를 연다 (안내 title 포함)', async () => {
    const { editor, onOpenThread } = await setup();
    const el = editor.view.dom.querySelector<HTMLElement>('[data-thread-id="t1"]')!;
    expect(el).toHaveAttribute('title', expect.stringContaining('Alt+Enter'));
    fireEvent.click(el);
    expect(onOpenThread).toHaveBeenCalledWith('t1');
  });

  it('H3 키보드: 강조 안에 커서를 두고 Alt+Enter', async () => {
    const { editor, onOpenThread } = await setup();
    act(() => editor.commands.setTextSelection(3));
    fireEvent.keyDown(editor.view.dom, { key: 'Enter', altKey: true });
    expect(onOpenThread).toHaveBeenCalledWith('t1');
  });
});
