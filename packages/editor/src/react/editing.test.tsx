// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isBlockId } from '../block-id.js';
import { BLOCKS, filterBlocks } from './blocks.js';
import { LibroEditor } from './LibroEditor.js';
import { slashItems } from './menus/SlashMenu.js';
import { createTranslate, EDITOR_MESSAGES } from './messages.js';
import { looksLikeMarkdown, markdownToHtml } from './plugins/paste.js';
import { testServices } from './test-services.test-util.js';

beforeAll(() => {
  // jsdom에 없는 레이아웃 API (ProseMirror·floating-ui)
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
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const t = createTranslate('ko');

async function mount(doc: unknown = { type: 'doc', content: [{ type: 'paragraph' }] }) {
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

/** 사용자 입력처럼 글자를 넣어 입력 규칙(마크다운 단축 입력)을 돌린다 */
function typeText(editor: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', (f) =>
      f(editor.view, from, to, ch, () => editor.state.tr.insertText(ch, from, to)),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
  }
}

const key = (editor: Editor, k: string, opts: KeyboardEventInit = {}) =>
  act(() => {
    fireEvent.keyDown(editor.view.dom, { key: k, ...opts });
  });

describe('BLK-02 슬래시 명령', () => {
  it('BLK-02 이름·한글 별칭·영문 별칭으로 거른다', () => {
    const label = (b: (typeof BLOCKS)[number]) => t(b.label);
    expect(
      filterBlocks(BLOCKS, '제목', label)
        .map((b) => b.id)
        .slice(0, 3),
    ).toEqual(['heading1', 'heading2', 'heading3']);
    expect(filterBlocks(BLOCKS, 'h2', label)[0]!.id).toBe('heading2');
    expect(filterBlocks(BLOCKS, 'heading', label).map((b) => b.id)).toContain('heading1');
    expect(filterBlocks(BLOCKS, 'todo', label)[0]!.id).toBe('taskList');
    expect(filterBlocks(BLOCKS, '토글', label)[0]!.id).toBe('toggle');
    expect(filterBlocks(BLOCKS, 'zzz', label)).toEqual([]);
  });

  it('BLK-02 최근 사용 5개를 위에 보여준다', () => {
    localStorage.setItem('libro.slash.recent', JSON.stringify(['code', 'table']));
    const items = slashItems('', { t, available: () => true });
    expect(items.slice(0, 2).map((i) => [i.id, i.recent])).toEqual([
      ['code', true],
      ['table', true],
    ]);
  });

  it('BLK-02 `/`를 치면 listbox가 뜨고 ↑↓·Enter로 넣는다. 편집 영역에 aria-activedescendant', async () => {
    const editor = await mount();
    act(() => editor.commands.focus());
    act(() => typeText(editor, '/제목'));
    const box = await screen.findByRole('listbox', { name: '블록 추가' });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    expect(editor.view.dom).toHaveAttribute(
      'aria-activedescendant',
      screen.getAllByRole('option')[0]!.id,
    );
    key(editor, 'ArrowDown');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    key(editor, 'Enter');
    await waitFor(() => expect(box).not.toBeInTheDocument());
    expect(editor.getJSON().content![0]).toMatchObject({ type: 'heading', attrs: { level: 2 } });
    expect(editor.getText()).toBe('');
  });

  it('BLK-02·BLK-10 한글 조합 중 Enter는 항목을 고르지 않는다', async () => {
    const editor = await mount();
    act(() => editor.commands.focus());
    act(() => typeText(editor, '/코드'));
    await screen.findByRole('listbox');
    key(editor, 'Enter', { isComposing: true, keyCode: 229 });
    // 조합 중 Enter는 슬래시 메뉴가 가로채지 않는다 → 코드 블록이 들어가지 않는다
    expect(JSON.stringify(editor.getJSON())).not.toContain('codeBlock');
  });

  it('BLK-02·BLK-05 슬래시 메뉴에서 Esc는 메뉴만 닫는다(블록 선택 모드로 가지 않음) → Backspace가 블록을 지우지 않는다', async () => {
    const editor = await mount({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '회의 내용 ' }] }],
    });
    act(() => editor.commands.focus('end'));
    act(() => typeText(editor, '/'));
    await screen.findByRole('listbox');
    key(editor, 'Escape');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(editor.state.selection).toBeInstanceOf(TextSelection);
    key(editor, 'Backspace');
    expect(editor.getText()).toContain('회의 내용');
  });

  it('BLK-02 Esc로 닫는다', async () => {
    const editor = await mount();
    act(() => editor.commands.focus());
    act(() => typeText(editor, '/'));
    await screen.findByRole('listbox');
    key(editor, 'Escape');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });
});

describe('BLK-04 마크다운 단축 입력', () => {
  it.each([
    ['# ', 'heading'],
    ['- ', 'bulletList'],
    ['1. ', 'orderedList'],
    ['[] ', 'taskList'],
    ['> ', 'blockquote'],
    ['>> ', 'details'],
    ['```', 'codeBlock'],
  ])('BLK-04 %s → %s', async (input, type) => {
    const editor = await mount();
    act(() => editor.commands.focus());
    act(() => typeText(editor, input + (input === '```' ? ' ' : '')));
    expect(editor.getJSON().content![0]!.type).toBe(type);
  });

  it('BLK-04 **굵게** 인라인 변환, 변환 직후 Backspace로 되돌린다', async () => {
    const editor = await mount();
    act(() => editor.commands.focus());
    act(() => typeText(editor, '**굵게**'));
    expect(editor.getJSON().content![0]!.content![0]).toMatchObject({
      text: '굵게',
      marks: [{ type: 'bold' }],
    });
    act(() => {
      editor.commands.undoInputRule();
    });
    expect(editor.getText()).toBe('**굵게**');
  });
});

describe('BLK-05 블록 단축키 · 블록 선택 모드', () => {
  const three = {
    type: 'doc',
    content: ['가', '나', '다'].map((text, i) => ({
      type: 'paragraph',
      attrs: { blockId: `01JF00000000000000000000${i}A` },
      content: [{ type: 'text', text }],
    })),
  };

  it('BLK-05 Ctrl+Shift+↓ 블록 이동 (blockId 유지), 결과를 aria-live로 알린다', async () => {
    const editor = await mount(three);
    act(() => editor.commands.setTextSelection(2));
    key(editor, 'ArrowDown', { ctrlKey: true, shiftKey: true });
    expect(editor.getText({ blockSeparator: '|' })).toBe('나|가|다');
    expect(editor.getJSON().content![1]!.attrs!.blockId).toBe('01JF000000000000000000000A');
    expect(screen.getByText('블록을 아래로 옮겼습니다')).toBeInTheDocument();
  });

  it('BLK-05 Ctrl+D 복제는 새 blockId', async () => {
    const editor = await mount(three);
    act(() => editor.commands.setTextSelection(2));
    key(editor, 'd', { ctrlKey: true });
    const ids = editor.getJSON().content!.map((n) => n.attrs!.blockId);
    expect(editor.getText({ blockSeparator: '|' })).toBe('가|가|나|다');
    expect(new Set(ids).size).toBe(4);
    expect(ids.every(isBlockId)).toBe(true);
  });

  it('BLK-05 Ctrl+Alt+1 제목 1, Ctrl+Alt+0 문단', async () => {
    const editor = await mount(three);
    act(() => editor.commands.setTextSelection(2));
    key(editor, '1', { ctrlKey: true, altKey: true });
    expect(editor.getJSON().content![0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    key(editor, '0', { ctrlKey: true, altKey: true });
    expect(editor.getJSON().content![0]!.type).toBe('paragraph');
  });

  it('BLK-05 Esc 블록 선택 모드 → ↓ 다음 블록 → Enter 블록 메뉴 → Delete', async () => {
    const editor = await mount(three);
    act(() => editor.commands.setTextSelection(2));
    key(editor, 'Escape');
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(screen.getByText(/블록 선택: 텍스트/)).toBeInTheDocument();
    key(editor, 'ArrowDown');
    expect((editor.state.selection as NodeSelection).node.textContent).toBe('나');
    key(editor, 'Enter');
    const menu = await screen.findByRole('dialog', { name: '블록 메뉴' });
    expect(screen.getByRole('combobox', { name: '동작 검색…' })).toHaveAttribute(
      'aria-controls',
      'libro-block-menu-list',
    );
    expect(screen.getByRole('listbox', { name: '블록 메뉴' })).toBeInTheDocument();
    expect(menu).toHaveTextContent('삭제');
    fireEvent.click(screen.getByRole('option', { name: /삭제/ }));
    expect(editor.getText({ blockSeparator: '|' })).toBe('가|다');
    expect(screen.getByText('블록을 삭제했습니다')).toBeInTheDocument();
  });
});

describe('BLK-07 붙여넣기 변환', () => {
  it('BLK-07 마크다운 텍스트를 알아본다', () => {
    expect(looksLikeMarkdown('# 제목\n본문')).toBe(true);
    expect(looksLikeMarkdown('- 하나\n- 둘')).toBe(true);
    expect(looksLikeMarkdown('그냥 문장입니다.')).toBe(false);
  });
  it('BLK-07 마크다운 → HTML(원시 HTML은 글자로) → 스키마 블록', async () => {
    const html = markdownToHtml('## 소제목\n\n- [ ] 일\n\n<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    const editor = await mount();
    act(() => {
      editor.commands.setContent(html);
    });
    expect(editor.getJSON().content![0]).toMatchObject({ type: 'heading', attrs: { level: 2 } });
    expect(JSON.stringify(editor.getJSON())).not.toContain('"script"');
  });
});

describe('UX-02 편집기 문구', () => {
  it('en은 ko와 같은 키를 모두 갖는다', () => {
    expect(Object.keys(EDITOR_MESSAGES.en).sort()).toEqual(Object.keys(EDITOR_MESSAGES.ko).sort());
  });
});
