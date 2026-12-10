// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { Editor, JSONContent } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MAX_NESTING_DEPTH, nestingDepth } from '../schema/nesting-limit.js';
import { applyBlock } from './blocks.js';
import { LibroEditor } from './LibroEditor.js';
import { testServices } from './test-services.test-util.js';

// QA M1 웹 버그 B6(중첩 최대 10)·B10(목차 넣은 뒤 커서)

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
});
afterEach(() => cleanup());

async function mount(content: JSONContent) {
  let ed: Editor | null = null;
  render(
    <LibroEditor
      services={testServices()}
      ariaLabel="본문"
      content={content}
      editable
      onReady={(e) => (ed = e)}
    />,
  );
  await waitFor(() => expect(ed).not.toBeNull());
  return ed as unknown as Editor;
}

/** depth단계로 중첩된 글머리 목록 */
function nested(depth: number): JSONContent {
  const li = (text: string, child?: JSONContent): JSONContent => ({
    type: 'listItem',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, ...(child ? [child] : [])],
  });
  // 가장 깊은 목록에는 형 항목을 하나 둔다 → 목록 keymap이라면 Tab으로 한 단계 더 넣을 수 있는 자리
  let list: JSONContent = { type: 'bulletList', content: [li('형'), li(`깊이 ${depth}`)] };
  for (let d = depth - 1; d >= 1; d--)
    list = { type: 'bulletList', content: [li(`깊이 ${d}`, list)] };
  return { type: 'doc', content: [list] };
}

describe('BLK-03 중첩 깊이 (QA B6)', () => {
  it('B6 깊이 10에서는 Tab으로 더 넣지 못하고, 9에서는 넣는다', async () => {
    const nine = await mount(nested(MAX_NESTING_DEPTH - 1));
    act(() => nine.commands.setTextSelection(nine.state.doc.content.size - 3));
    const json9 = JSON.stringify(nine.getJSON());
    act(() => {
      nine.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(nestingDepth(nine.state)).toBe(MAX_NESTING_DEPTH);
    expect(JSON.stringify(nine.getJSON())).not.toBe(json9);
    cleanup();
    const editor = await mount(nested(MAX_NESTING_DEPTH));
    act(() => editor.commands.setTextSelection(editor.state.doc.content.size - 3));
    expect(nestingDepth(editor.state)).toBe(MAX_NESTING_DEPTH);
    const before = editor.getJSON();
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(editor.getJSON()).toEqual(before);
  });
});

describe('BLK-08 목차 넣기 (QA B10)', () => {
  it('B10 마지막 빈 문단에서 /목차 → 목차 뒤에 빈 문단, 커서는 그 문단(목차를 지우지 않는다)', async () => {
    const editor = await mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    act(() => {
      editor.commands.setTextSelection(1);
      applyBlock(editor, 'toc');
    });
    const types = editor.getJSON().content!.map((n) => n.type);
    expect(types).toEqual(['toc', 'paragraph']);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    act(() => void editor.commands.insertContent('다음 글'));
    expect(editor.getJSON().content!.map((n) => n.type)).toEqual(['toc', 'paragraph']);
  });
});
