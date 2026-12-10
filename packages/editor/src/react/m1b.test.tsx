// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { lowlight } from '../schema/nodes/code-block.js';
import { LibroEditor } from './LibroEditor.js';
import { draggedBlockIds } from './menus/BlockHandle.js';
import { ensureLanguage } from './plugins/highlight-loader.js';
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

async function mount(doc: unknown) {
  let ed: Editor | null = null;
  render(
    <LibroEditor
      services={testServices()}
      ariaLabel="본문"
      content={doc as never}
      onReady={(e) => (ed = e)}
    />,
  );
  await waitFor(() => expect(ed).not.toBeNull());
  return ed as unknown as Editor;
}

function paste(editor: Editor, text: string) {
  const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData: unknown;
  };
  ev.clipboardData = { files: [], getData: (t: string) => (t === 'text/plain' ? text : '') };
  act(() => {
    editor.view.dom.dispatchEvent(ev);
  });
}

describe('BLK-07 URL 붙여넣기 → 링크 · 북마크 카드', () => {
  it('BLK-07 바깥 URL은 먼저 링크, 메뉴에서 북마크 카드를 고르면 카드 블록으로', async () => {
    const editor = await mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    act(() => editor.commands.focus());
    paste(editor, 'https://www.sae-a.com/ko');
    expect(editor.getJSON().content![0]!.content![0]).toMatchObject({
      text: 'https://www.sae-a.com/ko',
      marks: [{ type: 'link' }],
    });
    const menu = await screen.findByRole('menu', { name: '붙여넣기 방식' });
    fireEvent.click(screen.getByRole('menuitem', { name: '북마크 카드' }));
    expect(menu).not.toBeInTheDocument();
    const types = editor.getJSON().content!.map((n) => n.type);
    expect(types).toContain('bookmark');
    expect(JSON.stringify(editor.getJSON())).not.toContain('"link"');
    expect(await screen.findByRole('link', { name: 'sae-a.com 새 창으로 열기' })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow',
    );
  });

  it('BLK-07 Esc면 링크 그대로', async () => {
    const editor = await mount({ type: 'doc', content: [{ type: 'paragraph' }] });
    act(() => editor.commands.focus());
    paste(editor, 'https://sae-a.com');
    await screen.findByRole('menu', { name: '붙여넣기 방식' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('menu', { name: '붙여넣기 방식' })).not.toBeInTheDocument(),
    );
    expect(editor.getJSON().content!.map((n) => n.type)).toEqual(['paragraph']);
  });
});

describe('BLK-08 구문 강조 문법은 쓸 때만 불러온다', () => {
  it('BLK-08 코어 lowlight는 빈 채로, 언어를 쓰면 등록된다', async () => {
    expect(lowlight.registered('python')).toBe(false);
    await expect(ensureLanguage('python')).resolves.toBe(true);
    expect(lowlight.registered('python')).toBe(true);
    await expect(ensureLanguage('nope')).resolves.toBe(false);
  });
  it('BLK-08 코드 블록 언어가 있으면 편집기가 문법을 불러온다', async () => {
    expect(lowlight.registered('rust')).toBe(false);
    await mount({
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'rust' },
          content: [{ type: 'text', text: 'fn main() {}' }],
        },
      ],
    });
    await waitFor(() => expect(lowlight.registered('rust')).toBe(true));
  });
});

describe('BLK-06 끄는 블록', () => {
  it('BLK-06 선택이 여러 최상위 블록에 걸치면 모두, 아니면 핸들 블록 하나', async () => {
    const ids = [
      '01JF00000000000000000000A1',
      '01JF00000000000000000000A2',
      '01JF00000000000000000000A3',
    ];
    const editor = await mount({
      type: 'doc',
      content: ids.map((blockId, i) => ({
        type: 'paragraph',
        attrs: { blockId },
        content: [{ type: 'text', text: `p${i}` }],
      })),
    });
    const node = editor.state.doc.child(1);
    expect(draggedBlockIds(editor, node, 4)).toEqual([ids[1]]);
    act(() => editor.commands.setTextSelection({ from: 2, to: 7 }));
    expect(draggedBlockIds(editor, node, 4)).toEqual([ids[0], ids[1]]);
  });
});

describe('M1 디자인 검토 반영', () => {
  it('COL-02 협업자 커서는 CSS 변수 색 클래스(collab-N)와 aria-hidden', async () => {
    const { renderCaret, renderCaretSelection, collabIndex } = await import('../schema/caret.js');
    const el = renderCaret({ id: 'u-1', name: '김세아', color: 'var(--collab-3)' });
    expect(el.className).toMatch(/collab-[1-8]/);
    expect(el.className).toContain(`collab-${collabIndex('u-1')}`);
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.textContent).toBe('김세아');
    expect(renderCaretSelection({ id: 'u-1' })).toMatchObject({
      class: `collaboration-carets__selection collab-${collabIndex('u-1')}`,
      'aria-hidden': 'true',
    });
  });

  it('BLK-01 토글 버튼: i18n 이름과 aria-expanded', async () => {
    await mount({
      type: 'doc',
      content: [
        {
          type: 'details',
          content: [
            { type: 'detailsSummary', content: [{ type: 'text', text: '요약' }] },
            { type: 'detailsContent', content: [{ type: 'paragraph' }] },
          ],
        },
      ],
    });
    const btn = await screen.findByRole('button', { name: '펼치기' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute('aria-expanded', 'true'));
    expect(btn).toHaveAccessibleName('접기');
  });

  it('UX-08 하위 페이지·페이지 멘션 링크는 base path를 붙인다', async () => {
    const id = '0193b6a0-0000-7000-8000-000000000201';
    await mount({
      type: 'doc',
      content: [
        { type: 'pageRef', attrs: { pageId: id, kind: 'subpage' } },
        {
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { kind: 'page', id, label: 'x' } }],
        },
      ],
    });
    const links = await screen.findAllByRole('link', { name: /대상 페이지/ });
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`/base/p/${id}`, `/base/p/${id}`]);
  });

  it('BLK-02 자리 표시 문구에 백틱이 없다', async () => {
    const { createTranslate } = await import('./messages.js');
    expect(createTranslate('ko')('placeholder.empty')).toBe('/를 눌러 블록 추가');
  });
});
