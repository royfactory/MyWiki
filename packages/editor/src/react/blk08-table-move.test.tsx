// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { Editor, JSONContent } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LibroEditor } from './LibroEditor.js';
import { canMoveTable, moveTableCommand } from './plugins/table-move.js';
import { testServices } from './test-services.test-util.js';

// BLK-08 단순 표 행·열 이동: 셀 내용·blockId 유지, 머리글 행·열 자리 유지, 실행 취소 한 단계, Ctrl/Cmd+Alt+방향키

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

const p = (text: string, blockId: string): JSONContent => ({
  type: 'paragraph',
  attrs: { blockId },
  content: [{ type: 'text', text }],
});
const cell = (type: 'tableCell' | 'tableHeader', r: number, c: number): JSONContent => ({
  type,
  content: [p(`r${r}c${c}`, `B${r}${c}`.padEnd(26, '0'))],
});
/** 3×3, 첫 행 머리글 */
const doc: JSONContent = {
  type: 'doc',
  content: [
    {
      type: 'table',
      attrs: { blockId: 'TABLE'.padEnd(26, '0') },
      content: [0, 1, 2].map((r) => ({
        type: 'tableRow',
        content: [0, 1, 2].map((c) => cell(r === 0 ? 'tableHeader' : 'tableCell', r, c)),
      })),
    },
  ],
};

async function mount() {
  let ed: Editor | null = null;
  render(
    <LibroEditor
      services={testServices()}
      ariaLabel="본문"
      content={doc}
      editable
      onReady={(e) => (ed = e)}
    />,
  );
  await waitFor(() => expect(ed).not.toBeNull());
  return ed as unknown as Editor;
}

/** 표를 [종류, 글자, blockId] 격자로 */
function grid(ed: Editor) {
  const table = ed.state.doc.firstChild!;
  const out: [string, string, string][][] = [];
  table.forEach((row) => {
    const r: [string, string, string][] = [];
    row.forEach((c) => r.push([c.type.name, c.textContent, c.firstChild!.attrs.blockId as string]));
    out.push(r);
  });
  return out;
}
const texts = (ed: Editor) => grid(ed).map((r) => r.map((c) => c[1]));
const types = (ed: Editor) => grid(ed).map((r) => r.map((c) => c[0]));

/** 셀(r,c) 안 글자 위치 */
function cellPos(ed: Editor, r: number, c: number) {
  let found = -1;
  ed.state.doc.descendants((n, pos) => {
    if (found < 0 && n.isTextblock && n.textContent === `r${r}c${c}`) found = pos + 2;
    return found < 0;
  });
  return found;
}

function key(ed: Editor, k: string) {
  const ev = new KeyboardEvent('keydown', { key: k, ctrlKey: true, altKey: true, bubbles: true });
  let handled = false;
  ed.view.someProp('handleKeyDown', (f) => (handled = f(ed.view, ev) || handled));
  return handled;
}

describe('BLK-08 표 행·열 이동', () => {
  it('행을 아래로: 내용·blockId가 함께 가고 머리글 행은 첫 행에 남는다', async () => {
    const ed = await mount();
    const before = grid(ed);
    ed.commands.setTextSelection(cellPos(ed, 0, 1));
    expect(moveTableCommand('down')(ed.state, ed.view.dispatch)).toBe(true);
    expect(texts(ed)).toEqual([
      ['r1c0', 'r1c1', 'r1c2'],
      ['r0c0', 'r0c1', 'r0c2'],
      ['r2c0', 'r2c1', 'r2c2'],
    ]);
    // blockId는 내용과 함께
    expect(grid(ed)[1]!.map((c) => c[2])).toEqual(before[0]!.map((c) => c[2]));
    expect(grid(ed)[0]!.map((c) => c[2])).toEqual(before[1]!.map((c) => c[2]));
    // 머리글 행 상태는 자리에 남는다
    expect(types(ed)[0]).toEqual(['tableHeader', 'tableHeader', 'tableHeader']);
    expect(types(ed)[1]).toEqual(['tableCell', 'tableCell', 'tableCell']);
    // 표 blockId 유지, 커서는 옮긴 셀
    expect(ed.state.doc.firstChild!.attrs.blockId).toBe('TABLE'.padEnd(26, '0'));
    expect(ed.state.selection.$head.parent.textContent).toBe('r0c1');
  });

  it('열을 왼쪽으로 + 실행 취소 한 단계로 되돌아간다', async () => {
    const ed = await mount();
    const before = grid(ed);
    ed.commands.setTextSelection(cellPos(ed, 2, 2));
    expect(moveTableCommand('left')(ed.state, ed.view.dispatch)).toBe(true);
    expect(texts(ed).map((r) => r.join(' '))).toEqual([
      'r0c0 r0c2 r0c1',
      'r1c0 r1c2 r1c1',
      'r2c0 r2c2 r2c1',
    ]);
    expect(grid(ed)[2]![1]![2]).toBe(before[2]![2]![2]);
    ed.commands.undo();
    expect(grid(ed)).toEqual(before);
  });

  it('머리글 열을 켠 표에서 열을 옮겨도 첫 열이 머리글로 남는다', async () => {
    const ed = await mount();
    ed.commands.setTextSelection(cellPos(ed, 1, 0));
    ed.commands.toggleHeaderColumn();
    ed.commands.setTextSelection(cellPos(ed, 1, 0));
    expect(moveTableCommand('right')(ed.state, ed.view.dispatch)).toBe(true);
    expect(texts(ed)[1]).toEqual(['r1c1', 'r1c0', 'r1c2']);
    expect(types(ed)[1]).toEqual(['tableHeader', 'tableCell', 'tableCell']);
  });

  it('가장자리에서는 옮기지 않는다 · 표 밖이면 명령이 없다', async () => {
    const ed = await mount();
    ed.commands.setTextSelection(cellPos(ed, 0, 0));
    expect(canMoveTable(ed.state, 'up')).toBe(false);
    expect(canMoveTable(ed.state, 'left')).toBe(false);
    expect(canMoveTable(ed.state, 'down')).toBe(true);
    expect(moveTableCommand('up')(ed.state, ed.view.dispatch)).toBe(false);
  });

  it('Ctrl+Alt+↑↓←→ 단축키', async () => {
    const ed = await mount();
    ed.commands.setTextSelection(cellPos(ed, 2, 0));
    expect(key(ed, 'ArrowUp')).toBe(true);
    expect(texts(ed)[1]![0]).toBe('r2c0');
    expect(key(ed, 'ArrowRight')).toBe(true);
    expect(texts(ed)[1]).toEqual(['r2c1', 'r2c0', 'r2c2']);
    expect(ed.state.selection.$head.parent.textContent).toBe('r2c0');
  });
});
