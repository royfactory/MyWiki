// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import { isBlockId } from '../block-id.js';
import { jsonToYDoc, yDocToJson } from '../ydoc.js';
import { LibroEditor } from './LibroEditor.js';
import { testServices } from './test-services.test-util.js';

afterEach(() => cleanup());

describe('LibroEditor', () => {
  it('BLK-01 편집 영역은 이름 있는 textbox이고, 새 블록에 blockId(ULID)가 붙는다', async () => {
    let ed: Editor | null = null;
    render(
      <LibroEditor
        services={testServices()}
        ariaLabel="본문"
        content={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '안녕' }] }],
        }}
        onReady={(e) => (ed = e)}
      />,
    );
    const box = screen.getByRole('textbox', { name: '본문' });
    expect(box).toHaveTextContent('안녕');
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await act(async () => {
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: '제목' }],
      });
    });
    const json = editor.getJSON();
    expect(json.content!.every((n) => isBlockId(n.attrs?.blockId))).toBe(true);
    const ids = json.content!.map((n) => n.attrs!.blockId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('BLK-01 복제(같은 블록을 붙여넣기)하면 새 blockId를 받는다', async () => {
    let ed: Editor | null = null;
    const id = '01JF0000000000000000000001';
    render(
      <LibroEditor
        services={testServices()}
        ariaLabel="본문"
        content={{
          type: 'doc',
          content: [
            { type: 'paragraph', attrs: { blockId: id }, content: [{ type: 'text', text: 'a' }] },
          ],
        }}
        onReady={(e) => (ed = e)}
      />,
    );
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await act(async () => {
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: 'paragraph',
        attrs: { blockId: id },
        content: [{ type: 'text', text: 'b' }],
      });
    });
    const ids = editor.getJSON().content!.map((n) => n.attrs!.blockId);
    expect(ids[0]).toBe(id);
    expect(ids[1]).not.toBe(id);
    expect(isBlockId(ids[1])).toBe(true);
  });

  it('COL-01 collab: Y.Doc 내용을 그리고 편집이 Y.Doc에 반영된다', async () => {
    const doc: Y.Doc = jsonToYDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '01JF0000000000000000000002' },
          content: [{ type: 'text', text: '공동' }],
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
    expect(await screen.findByText('공동')).toBeInTheDocument();
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await act(async () => {
      editor.commands.insertContentAt(editor.state.doc.content.size, {
        type: 'paragraph',
        content: [{ type: 'text', text: '추가' }],
      });
    });
    expect(JSON.stringify(yDocToJson(doc))).toContain('추가');
  });
});
