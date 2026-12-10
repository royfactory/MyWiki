import { mergeAttributes, Node } from '@tiptap/core';
import { PAGE_REF_KINDS, type PageRefKind } from '../constants.js';
import { dataAttr, isUuid } from '../attrs.js';

/**
 * 하위 페이지 블록 · 페이지 링크 블록 (04 §5.2). 실제 트리 관계는 pages.parent_id가 진실이다.
 * 제목·아이콘은 문서에 저장하지 않고 화면이 pageId로 불러와 그린다(권한 없음·휴지통 표시 포함).
 */
export const PageRef = Node.create({
  name: 'pageRef',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      pageId: dataAttr('page-id', null, isUuid),
      kind: dataAttr('kind', 'link', (v) => (PAGE_REF_KINDS as readonly string[]).includes(v)),
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="page-ref"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'page-ref', class: 'libro-page-ref' }),
    ];
  },
});

export type { PageRefKind };
