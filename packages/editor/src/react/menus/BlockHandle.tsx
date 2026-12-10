import type { Editor } from '@tiptap/core';
import { DragHandle } from '@tiptap/extension-drag-handle-react';
import type { Node as PMNode } from '@tiptap/pm/model';
import { GripVertical, Plus } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useEditorServices } from '../services.js';
import { BlockMenu } from './BlockMenu.js';

/**
 * BLK-05·06 블록 핸들: 블록 첫 줄 왼쪽 -44px에 `+`(아래에 새 블록 + 슬래시 메뉴)와 `⋮⋮`(끌기·메뉴).
 * 06 §5.3 + 20×24, ⋮⋮ 18×24, 커서 grab/grabbing. 767px 이하에서는 숨긴다(UX-01)
 */
/** 끄는 최상위 블록들: 선택이 여러 최상위 블록에 걸치면 그것들, 아니면 핸들이 붙은 블록 (BLK-06) */
export function draggedBlockIds(editor: Editor, node: PMNode | null, pos: number): string[] {
  const { from, to, empty } = editor.state.selection;
  const own = node?.attrs.blockId;
  if (!empty) {
    const ids: string[] = [];
    editor.state.doc.forEach((child, offset) => {
      const end = offset + child.nodeSize;
      if (end > from && offset < to && typeof child.attrs.blockId === 'string')
        ids.push(child.attrs.blockId);
    });
    if (ids.length > 1 && typeof own === 'string' && ids.includes(own)) return ids;
  }
  return pos >= 0 && typeof own === 'string' ? [own] : [];
}

export function BlockHandle({
  editor,
  onMenu,
}: {
  editor: Editor;
  onMenu?: (open: boolean) => void;
}) {
  const { t, onBlocksDrag } = useEditorServices();
  const current = useRef<{ node: PMNode | null; pos: number }>({ node: null, pos: -1 });
  const [menu, setMenu] = useState<{ pos: number; anchor: HTMLElement | null } | null>(null);
  const grip = useRef<HTMLButtonElement>(null);

  const onNodeChange = useCallback(({ node, pos }: { node: PMNode | null; pos: number }) => {
    current.current = { node, pos };
  }, []);

  const addBelow = () => {
    const { node, pos } = current.current;
    if (!node || pos < 0) return;
    const at = pos + node.nodeSize;
    editor
      .chain()
      .insertContentAt(at, { type: 'paragraph' })
      .setTextSelection(at + 1)
      .insertContent('/')
      .focus()
      .run();
  };
  const close = useCallback(
    (refocus: boolean) => {
      setMenu(null);
      onMenu?.(false);
      if (refocus) editor.commands.focus();
    },
    [editor, onMenu],
  );

  if (!editor.isEditable) return null;
  return (
    <>
      <DragHandle
        editor={editor}
        onNodeChange={onNodeChange}
        onElementDragStart={() => {
          const { node, pos } = current.current;
          const ids = draggedBlockIds(editor, node, pos);
          if (ids.length) onBlocksDrag?.(ids);
        }}
        onElementDragEnd={() => onBlocksDrag?.(null)}
        className="libro-handle max-md:hidden"
      >
        <div className="flex items-center">
          <button
            type="button"
            aria-label={t('handle.add')}
            title={t('handle.add')}
            onClick={addBelow}
            className="inline-flex h-6 w-5 items-center justify-center rounded-xs text-editor-handle hover:bg-editor-handle-bg hover:text-editor-handle-hover focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Plus aria-hidden size={16} />
          </button>
          <button
            ref={grip}
            type="button"
            aria-label={t('handle.drag')}
            title={t('handle.drag')}
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={() => {
              const { pos } = current.current;
              if (pos < 0) return;
              setMenu({ pos, anchor: grip.current });
              onMenu?.(true);
            }}
            className="inline-flex h-6 w-[18px] cursor-grab items-center justify-center rounded-xs text-editor-handle hover:bg-editor-handle-bg hover:text-editor-handle-hover focus-visible:outline-2 focus-visible:outline-focus active:cursor-grabbing"
          >
            <GripVertical aria-hidden size={16} />
          </button>
        </div>
      </DragHandle>
      {menu && (
        <BlockMenu
          editor={editor}
          pos={menu.pos}
          anchor={menu.anchor}
          onClose={close}
          onMoved={(p) => {
            current.current = { node: editor.state.doc.nodeAt(p), pos: p };
          }}
        />
      )}
    </>
  );
}

/** 블록 선택 모드(Esc)에서 Enter로 여는 메뉴 */
export function KeyboardBlockMenu({
  editor,
  pos,
  onClose,
}: {
  editor: Editor;
  pos: number | null;
  onClose: () => void;
}) {
  if (pos === null) return null;
  return (
    <BlockMenu
      editor={editor}
      pos={pos}
      anchor={null}
      onClose={(refocus) => {
        onClose();
        if (refocus) editor.commands.focus();
      }}
    />
  );
}
