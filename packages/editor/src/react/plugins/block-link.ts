import type { Editor } from '@tiptap/core';

// PAGE-05 블록 링크 `…/p/<pageId>#b-<blockId>`: 열면 그 블록으로 스크롤하고 잠깐 강조(06 §5.3: 2초 → 600ms 동안 사라짐)

export const blockHash = (blockId: string) => `#b-${blockId}`;
export const blockIdFromHash = (hash: string): string | null => {
  const m = /^#b-([0-9A-HJKMNP-TV-Z]{26})$/.exec(hash);
  return m ? m[1]! : null;
};

export function findBlockPos(editor: Editor, blockId: string): number | null {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.attrs.blockId === blockId) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

export function scrollToBlock(editor: Editor, blockId: string): boolean {
  const pos = findBlockPos(editor, blockId);
  if (pos === null) return false;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return false;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  dom.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  dom.classList.add('libro-block-highlight');
  window.setTimeout(() => dom.classList.add('libro-block-highlight-out'), 2000);
  window.setTimeout(
    () => dom.classList.remove('libro-block-highlight', 'libro-block-highlight-out'),
    2600,
  );
  return true;
}
