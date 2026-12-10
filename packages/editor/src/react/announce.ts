import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorMessageKey } from './messages.js';

// 06 §9 블록 이동·중첩·선택·삭제·전환 결과를 aria-live로 알린다. 편집기 DOM에 이벤트를 쏘고 LibroEditor가 받아 읽힌다

export const ANNOUNCE_EVENT = 'libro-announce';

export function announce(editor: Editor, text: string) {
  if (editor.isDestroyed) return;
  editor.view.dom.dispatchEvent(new CustomEvent(ANNOUNCE_EVENT, { detail: text, bubbles: true }));
}

/** 노드 → 블록 이름 키 (블록 선택 모드 안내) */
export function blockLabelKey(node: PMNode): EditorMessageKey {
  switch (node.type.name) {
    case 'heading':
      return `block.heading${Math.min(3, Number(node.attrs.level) || 1)}` as EditorMessageKey;
    case 'bulletList':
    case 'listItem':
      return 'block.bulletList';
    case 'orderedList':
      return 'block.orderedList';
    case 'taskList':
    case 'taskItem':
      return 'block.taskList';
    case 'details':
      return 'block.toggle';
    case 'blockquote':
      return 'block.quote';
    case 'callout':
      return 'block.callout';
    case 'codeBlock':
      return 'block.code';
    case 'horizontalRule':
      return 'block.divider';
    case 'image':
      return 'block.image';
    case 'file':
      return 'block.file';
    case 'table':
      return 'block.table';
    case 'pageRef':
      return 'block.subpage';
    case 'toc':
      return 'block.toc';
    case 'bookmark':
      return 'block.bookmark';
    case 'databaseView':
      return 'block.dbTable';
    default:
      return 'block.paragraph';
  }
}

/** ⌘ 표기 (macOS) */
export const isMac = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const keyLabel = (keys: string) =>
  isMac()
    ? keys
        .replace(/Ctrl\+/g, '⌘')
        .replace(/Alt\+/g, '⌥')
        .replace(/Shift\+/g, '⇧')
    : keys;

/** 06 §5.3 메뉴 공통 선택 항목: bg.selection + 왼쪽 2px action.primary 막대 */
export const MENU_ITEM = 'relative flex cursor-pointer items-center gap-2 rounded-sm px-2';
export const MENU_ITEM_ACTIVE =
  'bg-selection before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-action-primary';
