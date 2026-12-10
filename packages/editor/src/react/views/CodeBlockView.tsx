import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Check, Copy, WrapText } from 'lucide-react';
import { useState } from 'react';
import { CODE_LANGUAGES } from '../../schema/nodes/code-block.js';
import { useEditorServices } from '../services.js';

/** BLK-08 코드 블록: 오른쪽 위 언어 선택·줄바꿈·복사(호버·포커스 시), Tab 들여쓰기는 확장이 처리 */
export function CodeBlockView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const { t } = useEditorServices();
  const [copied, setCopied] = useState(false);
  const lang = (node.attrs.language as string | null) ?? 'plaintext';
  const wrap = node.attrs.wrap === true;
  const editable = editor.isEditable;
  return (
    <NodeViewWrapper className="libro-code group/code relative">
      <div
        contentEditable={false}
        className="absolute top-2 right-2 z-10 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/code:opacity-100 group-hover/code:opacity-100"
      >
        <label className="sr-only" htmlFor={`lang-${node.attrs.blockId}`}>
          {t('code.language')}
        </label>
        <select
          id={`lang-${node.attrs.blockId}`}
          value={lang}
          disabled={!editable}
          onChange={(e) =>
            updateAttributes({ language: e.target.value === 'plaintext' ? null : e.target.value })
          }
          className="h-6 rounded-xs border border-line bg-canvas px-1 text-ui-caption text-secondary focus-visible:outline-2 focus-visible:outline-focus"
        >
          {CODE_LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-pressed={wrap}
          disabled={!editable}
          onClick={() => updateAttributes({ wrap: !wrap })}
          className="inline-flex h-6 items-center gap-1 rounded-xs border border-line bg-canvas px-1.5 text-ui-caption text-secondary hover:text-primary aria-pressed:text-link focus-visible:outline-2 focus-visible:outline-focus"
        >
          <WrapText aria-hidden size={13} />
          {t('code.wrap')}
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(node.textContent).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="inline-flex h-6 items-center gap-1 rounded-xs border border-line bg-canvas px-1.5 text-ui-caption text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
        >
          {copied ? <Check aria-hidden size={13} /> : <Copy aria-hidden size={13} />}
          <span aria-live="polite">{copied ? t('code.copied') : t('code.copy')}</span>
        </button>
      </div>
      <pre data-wrap={wrap ? 'true' : undefined} spellCheck={false}>
        <NodeViewContent<'code'> as="code" className={`language-${lang}`} />
      </pre>
    </NodeViewWrapper>
  );
}
