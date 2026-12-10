import { Extension, InputRule } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, type EditorState } from '@tiptap/pm/state';
import { MENTION_KEY, PAGE_LINK_KEY } from '../menus/MentionSuggest.js';
import { SLASH_KEY } from '../menus/SlashMenu.js';
import {
  currentBlock,
  duplicateBlock,
  moveBlock,
  selectBlock,
  selectSibling,
} from './block-ops.js';
import {
  moveTableCommand,
  TABLE_MOVE_ANNOUNCE,
  type TableAnnounceKind,
  type TableMoveDir,
} from './table-move.js';

export type AnnounceKind =
  'movedUp' | 'movedDown' | 'duplicated' | 'deleted' | 'blockSelected' | TableAnnounceKind;

export interface LibroKeymapOptions {
  /** Ctrl+Shift+K 링크 (선택 툴바의 링크 입력을 연다) */
  onLink: () => void;
  /** 블록 선택 모드에서 Enter → 블록 메뉴 */
  onBlockMenu: (pos: number) => void;
  /** Ctrl+Shift+M 댓글 (03 §22) */
  onComment: () => void;
  /** 스크린리더 알림 (aria-live). node = 선택된 블록 */
  announce: (kind: AnnounceKind, node?: PMNode) => void;
}

/** 슬래시·멘션처럼 편집기 안에서 열리는 메뉴가 있으면 Esc·↑↓·Enter는 그 메뉴 몫이다 */
const menuOpen = (state: EditorState) =>
  [SLASH_KEY, MENTION_KEY, PAGE_LINK_KEY].some(
    (k) => !!(k.getState(state) as { active?: boolean } | undefined)?.active,
  );

/**
 * 03 §22 편집기 단축키 + BLK-04 `>> ` 토글. 한글 조합 중에는 ProseMirror가 keydown을 키맵에 넘기지 않는다(composing),
 * 그래도 한 번 더 확인한다(BLK-10).
 */
export const LibroKeymap = Extension.create<LibroKeymapOptions>({
  name: 'libroKeymap',
  priority: 120,
  addOptions() {
    return { onLink: () => {}, onComment: () => {}, onBlockMenu: () => {}, announce: () => {} };
  },
  addInputRules() {
    return [
      new InputRule({
        find: /^>>\s$/,
        handler: ({ range, chain }) => {
          chain().deleteRange(range).setDetails().run();
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    const composing = () => this.editor.view.composing;
    const deleteSelectedBlock = () => {
      const sel = this.editor.state.selection;
      if (!(sel instanceof NodeSelection) || !sel.node.isBlock || composing()) return false;
      this.editor.commands.deleteSelection();
      this.options.announce('deleted');
      return true;
    };
    const announceSelected = () => {
      const sel = this.editor.state.selection;
      if (sel instanceof NodeSelection) this.options.announce('blockSelected', sel.node);
    };
    const heading = (level: 1 | 2 | 3) => () =>
      !composing() && this.editor.chain().focus().setHeading({ level }).run();
    // BLK-08 셀 안에서 Ctrl/Cmd+Alt+↑↓←→ = 행·열 이동 (표 밖이면 넘긴다)
    const tableMove = (dir: TableMoveDir) => () => {
      if (composing()) return false;
      const { state, view } = this.editor;
      if (!moveTableCommand(dir)(state, view.dispatch)) return false;
      this.options.announce(TABLE_MOVE_ANNOUNCE[dir]);
      return true;
    };
    return {
      'Mod-Alt-ArrowUp': tableMove('up'),
      'Mod-Alt-ArrowDown': tableMove('down'),
      'Mod-Alt-ArrowLeft': tableMove('left'),
      'Mod-Alt-ArrowRight': tableMove('right'),
      'Mod-Alt-0': () => !composing() && this.editor.chain().focus().setParagraph().run(),
      'Mod-Alt-1': heading(1),
      'Mod-Alt-2': heading(2),
      'Mod-Alt-3': heading(3),
      'Mod-Shift-ArrowUp': () => {
        const b = currentBlock(this.editor);
        if (!b || composing()) return false;
        if (moveBlock(this.editor, b, -1) !== null) this.options.announce('movedUp');
        return true;
      },
      'Mod-Shift-ArrowDown': () => {
        const b = currentBlock(this.editor);
        if (!b || composing()) return false;
        if (moveBlock(this.editor, b, 1) !== null) this.options.announce('movedDown');
        return true;
      },
      'Mod-d': () => {
        const b = currentBlock(this.editor);
        if (!b || composing()) return false;
        duplicateBlock(this.editor, b);
        this.options.announce('duplicated');
        return true;
      },
      'Mod-Shift-m': () => {
        if (composing() || this.editor.state.selection.empty) return false;
        this.options.onComment();
        return true;
      },
      'Mod-Shift-k': () => {
        if (composing()) return false;
        this.options.onLink();
        return true;
      },
      Escape: () => {
        if (composing() || menuOpen(this.editor.state)) return false;
        const sel = this.editor.state.selection;
        if (sel instanceof NodeSelection) {
          // 블록 선택 모드에서 Esc → 블록 안으로 돌아간다
          this.editor.commands.setTextSelection(
            Math.min(sel.from + 1, this.editor.state.doc.content.size),
          );
          return true;
        }
        const block = currentBlock(this.editor);
        if (!selectBlock(this.editor, block)) return false;
        if (block) this.options.announce('blockSelected', block.node);
        return true;
      },
      Delete: () => deleteSelectedBlock(),
      Backspace: () => deleteSelectedBlock(),
      ArrowUp: () => {
        if (menuOpen(this.editor.state) || !selectSibling(this.editor, -1)) return false;
        announceSelected();
        return true;
      },
      ArrowDown: () => {
        if (menuOpen(this.editor.state) || !selectSibling(this.editor, 1)) return false;
        announceSelected();
        return true;
      },
      Enter: () => {
        const sel = this.editor.state.selection;
        if (!(sel instanceof NodeSelection) || composing() || menuOpen(this.editor.state))
          return false;
        if (sel.node.isAtom) return false;
        this.options.onBlockMenu(sel.from);
        return true;
      },
    };
  },
});
