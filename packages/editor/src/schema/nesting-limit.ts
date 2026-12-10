import { Extension } from '@tiptap/core';

/** BLK-03(QA B6) 중첩 최대 깊이 10 */
export const MAX_NESTING_DEPTH = 10;
const NESTING = new Set(['listItem', 'taskItem', 'detailsContent', 'blockquote', 'callout']);

/** 커서 위치의 중첩 깊이 (목록 항목·할 일·토글·인용·콜아웃 안으로 들어간 단계) */
export function nestingDepth(state: {
  selection: { $from: { depth: number; node: (d: number) => { type: { name: string } } } };
}): number {
  const $from = state.selection.$from;
  let n = 0;
  for (let d = $from.depth; d > 0; d--) if (NESTING.has($from.node(d).type.name)) n += 1;
  return n;
}

/** 깊이 10에서 Tab(한 단계 더 넣기)을 막는다. 목록 keymap보다 먼저 */
export const NestingLimit = Extension.create({
  name: 'libroNestingLimit',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (this.editor.view.composing) return false;
        return nestingDepth(this.editor.state) >= MAX_NESTING_DEPTH;
      },
    };
  },
});
