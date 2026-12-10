import { mergeAttributes, Node } from '@tiptap/core';
import { dataAttr, isUuid } from '../attrs.js';

/**
 * DB-01 인라인 DB 블록 (06 §5.3 "인라인 DB", §5.6). DB 자체는 별도 페이지(pages kind=database, is_inline_db,
 * parent = 이 블록이 있는 페이지)이고 문서에는 참조만 둔다.
 * - databaseId: 인라인 DB 페이지 ID (필수)
 * - viewId: 처음 보여 줄 보기 (없으면 DB의 첫 보기)
 * 제목·행은 문서에 저장하지 않는다. 웹은 노드 뷰가 DB 보기를 그리고, 정적 렌더(PDF·내보내기)는 자리 표시만
 */
export const DatabaseView = Node.create<{ label: string }>({
  name: 'databaseView',
  addOptions() {
    // 정적 렌더(PDF·내보내기) 자리 표시 문구 — renderStaticHtml(doc, {lang})가 바꾼다
    return { label: '데이터베이스' };
  },
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      databaseId: dataAttr('database-id', null, isUuid),
      viewId: dataAttr('view-id', null, isUuid),
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="database-view"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'database-view',
        class: 'libro-database-view',
      }),
      ['span', { class: 'libro-database-view-label' }, this.options.label],
    ];
  },
  renderText() {
    return '';
  },
});
