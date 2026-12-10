import { mergeAttributes, Node } from '@tiptap/core';
import { dataAttr, dataNumberAttr, isUuid } from '../attrs.js';
import { IMAGE_ALIGNS } from '../constants.js';

/**
 * 이미지 블록 (BLK-01, FILE-01). 문서에는 fileId만 저장하고 주소는 화면이 GET /files/:id/url로 받는다
 * (서명 URL은 만료되므로 문서에 넣지 않는다). width는 본문 폭 기준 px(최소 80, 06 §5.3)
 */
export const Image = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      fileId: dataAttr('file-id', null, isUuid),
      alt: dataAttr('alt', null),
      caption: dataAttr('caption', null),
      width: dataNumberAttr('width'),
      align: dataAttr('align', 'center', (v) => (IMAGE_ALIGNS as readonly string[]).includes(v)),
    };
  },
  parseHTML() {
    return [{ tag: 'figure[data-type="image"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const caption = typeof node.attrs.caption === 'string' ? node.attrs.caption : '';
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { 'data-type': 'image', class: 'libro-image' }),
      ['div', { class: 'libro-image-frame', 'data-alt': String(node.attrs.alt ?? '') }],
      ['figcaption', {}, caption],
    ];
  },
});
