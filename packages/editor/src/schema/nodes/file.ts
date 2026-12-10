import { mergeAttributes, Node } from '@tiptap/core';
import { dataAttr, dataNumberAttr, isUuid } from '../attrs.js';

/** 파일 블록 (BLK-01, FILE-01): 44px 행, 아이콘 + 이름 + 크기 (06 §5.3) */
export const FileBlock = Node.create({
  name: 'file',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      fileId: dataAttr('file-id', null, isUuid),
      name: dataAttr('name', null),
      size: dataNumberAttr('size'),
      mime: dataAttr('mime', null),
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="file"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'file', class: 'libro-file' }),
      String(node.attrs.name ?? ''),
    ];
  },
});
