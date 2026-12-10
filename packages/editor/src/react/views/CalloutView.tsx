import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useState } from 'react';
import { DEFAULT_CALLOUT_ICON } from '../../schema/constants.js';
import { useEditorServices } from '../services.js';

/** 06 §5.3 콜아웃 아이콘 고르기 (자체 선택지, 다른 제품의 아이콘을 쓰지 않는다) */
const ICONS = ['📌', '💡', '✅', '⚠️', '❗', 'ℹ️', '📝', '🔒', '📣', '🧵'];

export function CalloutView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const { t } = useEditorServices();
  const [open, setOpen] = useState(false);
  const icon = (node.attrs.icon as string | null) ?? DEFAULT_CALLOUT_ICON;
  const color = node.attrs.color as string | null;
  return (
    <NodeViewWrapper className="libro-callout" data-color={color ?? undefined}>
      <span contentEditable={false} className="libro-callout-icon relative">
        <button
          type="button"
          aria-label={t('callout.icon')}
          aria-expanded={open}
          disabled={!editor.isEditable}
          onClick={() => setOpen((o) => !o)}
          className="rounded-sm leading-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          {icon}
        </button>
        {open && (
          <span
            role="menu"
            aria-label={t('callout.icon')}
            className="absolute top-8 left-0 z-20 grid w-[180px] grid-cols-5 gap-1 rounded-lg bg-canvas p-1 shadow-menu"
            onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
          >
            {ICONS.map((i) => (
              <button
                key={i}
                type="button"
                role="menuitemradio"
                aria-checked={i === icon}
                onClick={() => {
                  updateAttributes({ icon: i });
                  setOpen(false);
                }}
                className="inline-flex size-8 items-center justify-center rounded-sm text-ui-icon hover:bg-muted aria-checked:bg-mention focus-visible:outline-2 focus-visible:outline-focus"
              >
                {i}
              </button>
            ))}
          </span>
        )}
      </span>
      <NodeViewContent className="libro-callout-body" />
    </NodeViewWrapper>
  );
}
