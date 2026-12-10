import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import MarkdownIt from 'markdown-it';

// BLK-07 붙여넣기 변환
// - HTML(웹·Word·Google Docs·Confluence): 스키마가 파싱한다(지원하지 않는 서식은 버리고 텍스트 유지)
// - 일반 텍스트의 마크다운 → 블록 (Ctrl+Shift+V는 서식 없이)
// - 스프레드시트 범위: 클립보드 HTML의 <table> → 단순 표
// - 내부 페이지 URL만 → 페이지 멘션, 외부 URL만 → 링크(Link 확장 linkOnPaste)
// - 클립보드 이미지·파일 → 업로드(FILE-01)
// - 한 번에 1MB(텍스트 기준)까지

export const PASTE_MAX_BYTES = 1024 * 1024;

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

/** 마크다운으로 보이는 일반 텍스트인가 (블록 문법이나 강조가 하나라도) */
export function looksLikeMarkdown(text: string): boolean {
  return (
    /^(#{1,3} |[-*+] |\d+\. |> |```|- \[[ x]\] |---$|\|.+\|)/m.test(text) ||
    /\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`/.test(text)
  );
}

export function markdownToHtml(text: string): string {
  return md.render(text);
}

const URL_ONLY = /^\s*(https?:\/\/\S+|\/p\/[0-9a-f-]{36}\S*)\s*$/i;

export interface PasteOptions {
  /** 바깥 URL만 붙여넣었을 때: 링크로 넣은 범위를 알려 준다(웹이 "링크 · 북마크 카드" 메뉴를 띄운다) */
  onUrl: (pasted: { url: string; from: number; to: number }) => void;
  onFiles: (files: File[], pos: number) => void;
  internalPageId: (url: string) => string | null;
  onTooLarge: () => void;
}

export const LibroPaste = Extension.create<PasteOptions>({
  name: 'libroPaste',
  priority: 200,
  addOptions() {
    return { onUrl: () => {}, onFiles: () => {}, internalPageId: () => null, onTooLarge: () => {} };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    const editor = this.editor;
    let plain = false;
    return [
      new Plugin({
        key: new PluginKey('libroPaste'),
        props: {
          handleKeyDown: (_view, e) => {
            // Ctrl+Shift+V: 다음 붙여넣기는 서식 없이
            plain = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v';
            return false;
          },
          handlePaste: (view, event) => {
            const data = event.clipboardData;
            if (!data) return false;
            const asPlain = plain;
            plain = false;
            const files = [...(data.files ?? [])];
            const html = data.getData('text/html');
            const text = data.getData('text/plain');
            if (files.length && !text) {
              opts.onFiles(files, view.state.selection.from);
              return true;
            }
            if (new Blob([html || text]).size > PASTE_MAX_BYTES) {
              opts.onTooLarge();
              return true;
            }
            if (editor.isActive('codeBlock')) return false;
            if (asPlain) {
              editor.commands.insertContent(
                text.split('\n').map((line) => ({
                  type: 'paragraph',
                  content: line ? [{ type: 'text', text: line }] : [],
                })),
              );
              return true;
            }
            const urlMatch =
              !html || /^\s*<a [^>]*>[^<]*<\/a>\s*$/i.test(html) ? URL_ONLY.exec(text) : null;
            if (urlMatch) {
              const pageId = opts.internalPageId(urlMatch[1]!);
              if (pageId) {
                editor
                  .chain()
                  .focus()
                  .insertContent([
                    { type: 'mention', attrs: { kind: 'page', id: pageId, label: null } },
                    { type: 'text', text: ' ' },
                  ])
                  .run();
                return true;
              }
              // 바깥 URL: 링크로 넣고(기본) 선택 메뉴를 띄운다. 선택 영역이 있으면 Link 확장이 그 글자에 링크를 건다
              const url = urlMatch[1]!.trim();
              if (!view.state.selection.empty || !/^https?:/i.test(url)) return false;
              const from = view.state.selection.from;
              editor
                .chain()
                .focus()
                .insertContent({
                  type: 'text',
                  text: url,
                  marks: [{ type: 'link', attrs: { href: url } }],
                })
                .run();
              opts.onUrl({ url, from, to: from + url.length });
              return true;
            }
            if (!html && text && looksLikeMarkdown(text)) {
              editor.chain().focus().insertContent(markdownToHtml(text)).run();
              return true;
            }
            return false;
          },
          handleDrop: (view, event, _slice, moved) => {
            if (moved) return false;
            const files = [...(event.dataTransfer?.files ?? [])];
            if (!files.length) return false;
            const at =
              view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
              view.state.selection.from;
            event.preventDefault();
            opts.onFiles(files, at);
            return true;
          },
        },
      }),
    ];
  },
});
