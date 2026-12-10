import type { Editor } from '@tiptap/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MENU_ITEM, MENU_ITEM_ACTIVE } from '../announce.js';
import { useEditorServices } from '../services.js';

export interface PastedUrl {
  url: string;
  from: number;
  to: number;
}

/**
 * BLK-07 URL만 붙여넣으면 "링크 · 북마크 카드" 선택 메뉴. 먼저 링크로 넣어 두고(기본),
 * 북마크 카드를 고르면 그 글자를 지우고 카드 블록으로 바꾼다. Esc·다른 곳을 누르면 링크 그대로
 */
export function PasteUrlMenu({
  editor,
  pasted,
  onClose,
}: {
  editor: Editor;
  pasted: PastedUrl;
  onClose: () => void;
}) {
  const { t } = useEditorServices();
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    try {
      const c = editor.view.coordsAtPos(Math.min(pasted.to, editor.state.doc.content.size));
      setPos({ top: c.bottom + 4 + window.scrollY, left: c.left + window.scrollX });
    } catch {
      setPos(null);
    }
  }, [editor, pasted]);
  useEffect(() => {
    // 다른 입력이 들어오면 링크 그대로 둔다
    const close = () => onClose();
    editor.on('update', close);
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    document.addEventListener('mousedown', onDown);
    return () => {
      editor.off('update', close);
      document.removeEventListener('mousedown', onDown);
    };
  }, [editor, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((a) => 1 - a);
      else if (e.key === 'Enter') choose(active);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  const choose = (i: number) => {
    if (i === 1) {
      editor.off('update', onClose);
      editor
        .chain()
        .focus()
        .deleteRange({ from: pasted.from, to: pasted.to })
        .insertContent({ type: 'bookmark', attrs: { url: pasted.url } })
        .run();
    }
    onClose();
  };
  if (!pos) return null;
  const items = [t('paste.asLink'), t('paste.asBookmark')];
  return createPortal(
    <div
      ref={box}
      role="menu"
      aria-label={t('paste.menu')}
      style={{ top: pos.top, left: pos.left }}
      className="absolute z-50 w-[180px] rounded-lg bg-canvas p-1 text-primary shadow-menu"
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.map((label, i) => (
        <div
          key={label}
          role="menuitem"
          tabIndex={-1}
          aria-selected={i === active}
          onMouseEnter={() => setActive(i)}
          onClick={() => choose(i)}
          className={`${MENU_ITEM} h-8 text-ui-body ${i === active ? MENU_ITEM_ACTIVE : ''}`}
        >
          {label}
        </div>
      ))}
    </div>,
    document.body,
  );
}
