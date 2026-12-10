import { Highlight } from '@tiptap/extension-highlight';
import { TextStyle } from '@tiptap/extension-text-style';
import { isBlockColor } from '../constants.js';

/**
 * 글자색 (BLK-03): textStyle 마크의 color 속성에 **색 이름**만 저장한다(06 §2.5).
 * CSS 값(style="color: …")은 저장하지 않는다 → 테마가 바뀌면 값이 바뀌고, 붙여넣은 임의 색은 버린다.
 */
export const TextColor = TextStyle.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const v = el.getAttribute('data-color');
          return isBlockColor(v) ? v : null;
        },
        renderHTML: (attrs: Record<string, unknown>) =>
          isBlockColor(attrs.color) ? { 'data-color': attrs.color } : {},
      },
    };
  },
});

/** 배경색 (BLK-03): highlight 마크의 color 속성에 색 이름만 저장한다 */
export const BackgroundColor = Highlight.extend({
  addOptions() {
    return { ...this.parent!(), multicolor: true };
  },
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const v = el.getAttribute('data-color');
          return isBlockColor(v) ? v : null;
        },
        renderHTML: (attrs: Record<string, unknown>) =>
          isBlockColor(attrs.color) ? { 'data-color': attrs.color } : {},
      },
    };
  },
});
