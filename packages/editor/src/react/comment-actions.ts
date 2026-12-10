import type { Editor } from '@tiptap/core';
import type { Translate } from './messages.js';
import { createInlineAnchor } from './plugins/comments.js';
import type { EditorServices } from './services.js';

/** CMT-01 지금 선택으로 인라인 댓글 시작 (공동 편집 연결 전이면 안내) */
export function startInlineComment(editor: Editor, services: EditorServices, t: Translate) {
  if (!services.onComment) return;
  const anchor = createInlineAnchor(editor);
  if (!anchor) {
    services.notify(t('comment.needsSync'));
    return;
  }
  services.onComment({ kind: 'inline', anchor });
}
