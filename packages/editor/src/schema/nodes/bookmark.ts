import { mergeAttributes, Node } from '@tiptap/core';
import { isExternalUrl } from '../../href.js';
import { dataAttr } from '../attrs.js';

/** 북마크 카드에 보일 도메인 (www. 제외). URL이 아니면 빈 문자열 */
export function bookmarkDomain(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * BLK-07 북마크 카드 (06 §5.3): 높이 96px 카드. 링크 미리보기는 Phase 2라 MVP는 URL·도메인만 보여 주고
 * 외부 요청을 하지 않는다. url은 http/https만
 */
export const Bookmark = Node.create({
  name: 'bookmark',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return { url: dataAttr('url', null, isExternalUrl) };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="bookmark"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const url = isExternalUrl(node.attrs.url) ? (node.attrs.url as string) : '';
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'bookmark', class: 'libro-bookmark' }),
      [
        'a',
        { href: url, rel: 'noopener noreferrer nofollow', target: '_blank' },
        ['span', { class: 'libro-bookmark-title' }, bookmarkDomain(url) || url],
        ['span', { class: 'libro-bookmark-url' }, url],
      ],
    ];
  },
  renderText({ node }) {
    return String(node.attrs.url ?? '');
  },
});
