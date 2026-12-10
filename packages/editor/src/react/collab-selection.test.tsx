// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { jsonToYDoc } from '../ydoc.js';
import { LibroEditor } from './LibroEditor.js';
import { testServices } from './test-services.test-util.js';

// QA B5 (COL-01): 원격 변경이 같은 문단 앞쪽에 들어와도 내 커서는 내 글자 뒤에 남는다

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

describe('COL-01 원격 변경 뒤 커서 (B5)', () => {
  it('B5 같은 문단 앞에 상대 글자가 들어오면 커서도 그만큼 뒤로 — 내가 이어 치는 글자 순서가 유지된다', async () => {
    const mine = jsonToYDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000001' },
          content: [{ type: 'text', text: '기준 ' }],
        },
      ],
    });
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(mine));
    // 서로 주고받기 (provider 대신)
    mine.on(
      'update',
      (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(other, u, 'remote'),
    );
    other.on(
      'update',
      (u: Uint8Array, origin: unknown) => origin !== 'remote' && Y.applyUpdate(mine, u, 'remote'),
    );
    let ed: Editor | null = null;
    render(
      <LibroEditor
        services={testServices()}
        ariaLabel="본문"
        collab={{ document: mine }}
        onReady={(e) => (ed = e)}
      />,
    );
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await waitFor(() => expect(editor.getText()).toContain('기준'));
    const end = 1 + '기준 '.length;
    act(() => editor.chain().focus().setTextSelection(end).run());
    const typeMine = (ch: string) => act(() => void editor.commands.insertContent(ch));
    const typeOther = (ch: string) =>
      act(() => {
        const frag = other.getXmlFragment('default');
        const p = frag.get(0) as Y.XmlElement;
        const text = p.get(0) as Y.XmlText;
        text.insert(0, ch);
      });
    typeMine('[');
    typeOther('가');
    typeMine('A');
    typeOther('나');
    typeMine('B');
    typeMine(']');
    expect(editor.state.doc.firstChild!.textContent).toBe('나가기준 [AB]');
  });
});
