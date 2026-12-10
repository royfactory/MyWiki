// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { afterEach, describe, expect, it } from 'vitest';
import { LibroEditor } from './LibroEditor.js';
import { testServices } from './test-services.test-util.js';

afterEach(() => cleanup());

// QA4 IndexSizeError 근본 원인: 선택 툴바(BubbleMenu)에 매번 새 options·shouldShow를 넘기면 다시 그릴 때마다
// 편집기에 'updateOptions' 트랜잭션이 dispatch된다. 사용자가 막 친 글자(ProseMirror가 아직 읽지 않은 DOM 변경)가 있는
// 순간에 이 dispatch가 오면 옛 선택을 새 DOM에 쓰다가 IndexSizeError가 났다(댓글 입력칸 포커스 전 입력 + 패널 재렌더).
describe('BLK-03 선택 툴바 · 편집기 dispatch', () => {
  it('BLK-03 편집기를 감싼 화면이 다시 그려져도 선택 툴바는 편집기에 트랜잭션을 보내지 않는다', async () => {
    let ed: Editor | null = null;
    const content = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '앞부분 대상문구 뒷부분' }] }],
    };
    const services = testServices();
    const ui = (n: number) => (
      <LibroEditor
        services={services}
        ariaLabel="본문"
        content={content}
        editable
        // 부모가 다시 그릴 때마다 새 콜백 (PageView와 같다)
        onUpdate={() => void n}
        onReady={(e) => (ed = e)}
      />
    );
    const r = render(ui(0));
    await waitFor(() => expect(ed).not.toBeNull());
    const editor = ed as unknown as Editor;
    await act(async () => {
      editor.commands.setTextSelection({ from: 5, to: 9 });
      await new Promise((res) => setTimeout(res, 0));
    });
    const sent: Transaction[] = [];
    const orig = editor.view.dispatch.bind(editor.view);
    editor.view.dispatch = (tr: Transaction) => {
      sent.push(tr);
      orig(tr);
    };
    for (let i = 1; i <= 5; i++) {
      await act(async () => {
        r.rerender(ui(i));
        await new Promise((res) => setTimeout(res, 0));
      });
    }
    const fromMenus = sent.filter((tr) =>
      Object.values((tr as unknown as { meta: Record<string, unknown> }).meta).some(
        (m) => (m as { type?: string } | null)?.type === 'updateOptions',
      ),
    );
    expect(fromMenus).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
});
