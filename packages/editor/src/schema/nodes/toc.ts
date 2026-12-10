import { mergeAttributes, Node } from '@tiptap/core';

/** 목차 블록 (BLK-08): 내용은 저장하지 않고 화면이 제목 블록에서 만든다 */
export const Toc = Node.create({
  name: 'toc',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  parseHTML() {
    return [{ tag: 'div[data-type="toc"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toc', class: 'libro-toc' })];
  },
});
