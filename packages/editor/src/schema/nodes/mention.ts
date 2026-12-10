import { mergeAttributes, Node } from '@tiptap/core';
import { MENTION_KINDS } from '../constants.js';
import { dataAttr } from '../attrs.js';

/**
 * 인라인 멘션 (LINK-01~03): 사람(@이름) · 페이지 · 날짜.
 * - id: 사용자 ID 또는 페이지 ID (날짜는 null)
 * - label: 넣을 때의 표시 이름(검색·내보내기용 스냅샷). 화면은 id로 최신 이름을 그린다
 * - date: 날짜 멘션 값(YYYY-MM-DD)
 * 자동완성(@ 입력)은 @libro/editor/react에서 붙인다.
 */
export const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return {
      kind: dataAttr('kind', 'user', (v) => (MENTION_KINDS as readonly string[]).includes(v)),
      id: dataAttr('id', null),
      label: dataAttr('label', null),
      date: dataAttr('date', null, (v) => /^\d{4}-\d{2}-\d{2}$/.test(v)),
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="mention"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-type': 'mention', class: 'libro-mention' }),
      mentionText(node.attrs),
    ];
  },
  renderText({ node }) {
    return mentionText(node.attrs);
  },
});

export function mentionText(attrs: Record<string, unknown>): string {
  const label = typeof attrs.label === 'string' ? attrs.label : '';
  if (attrs.kind === 'user') return `@${label}`;
  if (attrs.kind === 'date') return typeof attrs.date === 'string' ? attrs.date : label;
  return label;
}
