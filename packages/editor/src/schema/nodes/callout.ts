import { mergeAttributes, Node } from '@tiptap/core';
import { DEFAULT_CALLOUT_ICON, isBlockColorValue } from '../constants.js';
import { dataAttr } from '../attrs.js';

/** 06 §5.3 콜아웃: 아이콘 + 배경색, 안에 어떤 블록이든 (BLK-06) */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      icon: dataAttr('icon', DEFAULT_CALLOUT_ICON, (v) => [...v].length <= 8),
      color: dataAttr('color', null, isBlockColorValue),
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]', contentElement: '[data-callout-body]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'callout', class: 'libro-callout' }),
      [
        'span',
        { class: 'libro-callout-icon', contenteditable: 'false', 'aria-hidden': 'true' },
        String(node.attrs.icon ?? DEFAULT_CALLOUT_ICON),
      ],
      ['div', { class: 'libro-callout-body', 'data-callout-body': '' }, 0],
    ];
  },
});
