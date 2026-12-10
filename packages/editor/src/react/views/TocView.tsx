import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useState } from 'react';
import { scrollToBlock } from '../plugins/block-link.js';
import { useEditorServices } from '../services.js';

interface Heading {
  blockId: string | null;
  level: number;
  text: string;
}

function headingsOf(editor: ReactNodeViewProps['editor']): Heading[] {
  const out: Heading[] = [];
  editor.state.doc.descendants((n) => {
    if (n.type.name === 'heading') {
      out.push({
        blockId: (n.attrs.blockId as string | null) ?? null,
        level: n.attrs.level as number,
        text: n.textContent,
      });
      return false;
    }
    return true;
  });
  return out;
}

/** BLK-08 목차: 제목 블록으로 자동 생성, 누르면 그 제목으로 이동. 06 §5.3 단계별 들여쓰기 16px, text.secondary 14px */
export function TocView({ editor, selected }: ReactNodeViewProps) {
  const { t } = useEditorServices();
  const [items, setItems] = useState(() => headingsOf(editor));
  useEffect(() => {
    const update = () => setItems(headingsOf(editor));
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor]);
  return (
    <NodeViewWrapper
      as="nav"
      className={`libro-toc ${selected ? 'bg-selection' : ''}`}
      aria-label={t('toc.label')}
      data-drag-handle
    >
      {items.length ? (
        <ul contentEditable={false} className="m-0 list-none p-0">
          {items.map((h, i) => (
            <li key={`${h.blockId ?? i}`} style={{ paddingLeft: (h.level - 1) * 16 }}>
              <button
                type="button"
                onClick={() => h.blockId && scrollToBlock(editor, h.blockId)}
                className="rounded-xs py-0.5 text-left text-ui-body text-secondary underline decoration-[var(--text-page-link-underline)] underline-offset-2 hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
              >
                {h.text || t('pageRef.untitled')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p contentEditable={false} className="m-0 text-ui-body text-tertiary">
          {t('toc.empty')}
        </p>
      )}
    </NodeViewWrapper>
  );
}
