import type { CommentDoc, MentionSuggestResponse } from '@libro/shared';
import { Extension, type JSONContent } from '@tiptap/core';
import { Placeholder } from '@tiptap/extension-placeholder';
import { StarterKit } from '@tiptap/starter-kit';
import { EditorContent, useEditor } from '@tiptap/react';
import { useMemo, useRef, useState } from 'react';
import { isAllowedHref } from '../href.js';
import { Mention } from '../schema/nodes/mention.js';
import { MENTION_KEY, MentionSuggest } from './menus/MentionSuggest.js';
import { createTranslate, type EditorLang } from './messages.js';

// CMT-01~03 작은 댓글 편집기: 굵게·기울임·코드·링크·멘션(사람·페이지), 문단·줄바꿈.
// Enter 보내기 · Shift+Enter 줄바꿈 · Esc 취소. 한글 조합 중 Enter는 보내지 않는다(BLK-10)

export interface CommentEditorProps {
  lang: EditorLang;
  ariaLabel?: string;
  placeholder?: string;
  initial?: CommentDoc | null;
  autoFocus?: boolean;
  suggest?: (q: string, signal: AbortSignal) => Promise<MentionSuggestResponse>;
  notify?: (m: string) => void;
  /** 볼 수 없는 사람 멘션 → 안내 + 공유하기 */
  onCannotView?: (user: { id: string; name: string }) => void;
  onSubmit: (doc: CommentDoc) => void | Promise<void>;
  onCancel?: () => void;
  className?: string;
  /** 보내기 버튼 글자(주면 아래에 primary 버튼 + 취소) */
  submitLabel?: string;
}

/** 편집기 JSON → 댓글 계약(CommentDoc). 날짜 멘션·허용 밖 링크는 글자로 */
export function toCommentDoc(json: JSONContent): CommentDoc | null {
  const paragraphs = (json.content ?? []).map((p) => {
    const content: NonNullable<CommentDoc['content'][number]['content']> = [];
    for (const n of p.content ?? []) {
      if (n.type === 'text' && n.text) {
        const marks = (n.marks ?? [])
          .map((m) =>
            m.type === 'link'
              ? typeof m.attrs?.href === 'string' && isAllowedHref(m.attrs.href)
                ? { type: 'link' as const, attrs: { href: m.attrs.href as string } }
                : null
              : m.type === 'bold' || m.type === 'italic' || m.type === 'code'
                ? { type: m.type as 'bold' | 'italic' | 'code' }
                : null,
          )
          .filter((m): m is NonNullable<typeof m> => !!m);
        content.push({ type: 'text', text: n.text, ...(marks.length ? { marks } : {}) });
      } else if (n.type === 'hardBreak') content.push({ type: 'hardBreak' });
      else if (n.type === 'mention') {
        const a = n.attrs ?? {};
        if ((a.kind === 'user' || a.kind === 'page') && typeof a.id === 'string')
          content.push({
            type: 'mention',
            attrs: { kind: a.kind, id: a.id, ...(a.label ? { label: String(a.label) } : {}) },
          });
        else if (a.kind === 'date' && a.date) content.push({ type: 'text', text: String(a.date) });
      }
    }
    return { type: 'paragraph' as const, ...(content.length ? { content } : {}) };
  });
  // 앞뒤 빈 문단은 뺀다
  while (paragraphs.length && !paragraphs[0]!.content) paragraphs.shift();
  while (paragraphs.length && !paragraphs.at(-1)!.content) paragraphs.pop();
  return paragraphs.length ? { type: 'doc', content: paragraphs } : null;
}

export function CommentEditor({
  lang,
  ariaLabel,
  placeholder,
  initial,
  autoFocus,
  suggest,
  notify,
  onCannotView,
  onSubmit,
  onCancel,
  className,
  submitLabel,
}: CommentEditorProps) {
  const t = useMemo(() => createTranslate(lang), [lang]);
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const editor = useEditor({
    immediatelyRender: true,
    autofocus: autoFocus ? 'end' : false,
    content: (initial as JSONContent | null) ?? undefined,
    extensions: [
      // 댓글 스키마(CommentDoc): 문단·줄바꿈·굵게·기울임·코드·링크만
      StarterKit.configure({
        heading: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        listKeymap: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        underline: false,
        dropcursor: false,
        gapcursor: false,
        trailingNode: false,
        link: {
          openOnClick: false,
          autolink: true,
          isAllowedUri: (u) => isAllowedHref(u),
          HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: null },
        },
      }),
      Mention,
      Placeholder.configure({ placeholder: placeholder ?? t('comment.placeholder') }),
      ...(suggest
        ? [
            MentionSuggest.configure({
              t,
              lang,
              suggest,
              dates: false,
              pageLinks: false,
              ...(notify ? { notify } : {}),
              ...(onCannotView ? { onCannotView } : {}),
            }),
          ]
        : []),
      Extension.create({
        name: 'commentKeys',
        addKeyboardShortcuts() {
          // 멘션 목록이 열려 있으면 Enter·Esc는 그 목록 몫이다(보내기·닫기 아님)
          const mentionOpen = () =>
            !!(MENTION_KEY.getState(this.editor.state) as { active?: boolean } | undefined)?.active;
          return {
            Enter: () =>
              this.editor.view.composing || mentionOpen() ? false : (void sendRef.current(), true),
            'Mod-Enter': () =>
              this.editor.view.composing || mentionOpen() ? false : (void sendRef.current(), true),
            'Shift-Enter': () => this.editor.commands.setHardBreak(),
            Escape: () => {
              if (this.editor.view.composing || mentionOpen() || !cancelRef.current) return false;
              cancelRef.current();
              return true;
            },
          };
        },
      }),
    ],
    editorProps: {
      attributes: {
        class: 'libro-comment-editor',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': ariaLabel ?? t('comment.label'),
      },
    },
  });
  // 보내기: 성공해야 지운다(실패하면 내용 유지), 보내는 중에는 다시 보내지 않는다
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const sendRef = useRef<() => Promise<void>>(async () => {});
  sendRef.current = async () => {
    if (!editor || busyRef.current) return;
    const doc = toCommentDoc(editor.getJSON());
    if (!doc) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await submitRef.current(doc);
      if (!editor.isDestroyed) editor.commands.clearContent();
    } catch {
      // 호출한 쪽이 알렸다. 내용은 그대로 둔다
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <div className={className} aria-busy={busy || undefined}>
      <EditorContent editor={editor} />
      {submitLabel && (
        <div className="mt-1 flex justify-end gap-1">
          {onCancel && (
            <button
              type="button"
              onClick={() => onCancel()}
              className="h-7 rounded-sm px-2.5 text-ui-body-sm text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            >
              {t('comment.cancel')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void sendRef.current()}
            className="h-7 rounded-sm bg-action-primary px-2.5 text-ui-body-sm font-semibold text-on-brand hover:bg-action-primary-hover disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {submitLabel}
          </button>
        </div>
      )}
    </div>
  );
}
