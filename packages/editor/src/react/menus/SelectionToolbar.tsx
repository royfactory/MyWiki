import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  Bold,
  Code,
  Italic,
  Link2,
  MessageSquare,
  Palette,
  Strikethrough,
  Underline,
} from 'lucide-react';
import { TextSelection } from '@tiptap/pm/state';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isAllowedHref } from '../../href.js';
import { applyBlock, BLOCKS, currentBlockId } from '../blocks.js';
import { keyLabel } from '../announce.js';
import { startInlineComment } from '../comment-actions.js';
import { useEditorServices } from '../services.js';
import { BLOCK_COLORS, COLOR_LABEL } from './colors.js';

/**
 * BLK-03 선택 툴바: 블록 전환, 굵게·기울임·밑줄·취소선·코드, 링크, 색, 댓글(M2).
 * 06 §5.3 높이 36px, 항목 28px, shadow.menu, 선택 영역 위 8px
 */
export function SelectionToolbar({ editor, linkRequest }: { editor: Editor; linkRequest: number }) {
  const services = useEditorServices();
  const { t } = services;
  const [mode, setMode] = useState<'main' | 'link' | 'color'>('main');
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: (e.getAttributes('link').href as string | undefined) ?? null,
      block: currentBlockId(e),
      color: (e.getAttributes('textStyle').color as string | undefined) ?? null,
      bg: (e.getAttributes('highlight').color as string | undefined) ?? null,
    }),
  });
  useEffect(() => {
    if (linkRequest > 0 && !editor.state.selection.empty) setMode('link');
  }, [linkRequest, editor]);

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: 'top', offset: 8 }}
      shouldShow={({ editor: e, state: s }) =>
        e.isEditable &&
        !s.selection.empty &&
        !e.isActive('codeBlock') &&
        s.selection instanceof TextSelection
      }
      className="z-40"
    >
      <div
        role="toolbar"
        aria-label={t('toolbar.label')}
        className="flex h-9 items-center gap-0.5 rounded-lg bg-canvas px-1 text-primary shadow-menu"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setMode('main');
            editor.commands.focus();
          }
        }}
      >
        {mode === 'link' ? (
          <LinkInput editor={editor} current={state.link} onDone={() => setMode('main')} />
        ) : mode === 'color' ? (
          <ColorPicker
            editor={editor}
            current={{ color: state.color, bg: state.bg }}
            onDone={() => setMode('main')}
          />
        ) : (
          <>
            <label className="sr-only" htmlFor="libro-toolbar-block">
              {t('toolbar.turnInto')}
            </label>
            <select
              id="libro-toolbar-block"
              value={state.block}
              onChange={(e) => applyBlock(editor, e.target.value)}
              className="h-7 max-w-[120px] rounded-sm border-0 bg-transparent px-1 text-ui-body-sm text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            >
              {BLOCKS.filter((b) => b.turnInto).map((b) => (
                <option key={b.id} value={b.id}>
                  {t(b.label)}
                </option>
              ))}
            </select>
            <Sep />
            <Btn
              label={t('toolbar.bold')}
              kbd="Ctrl+B"
              pressed={state.bold}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <Bold size={16} />
            </Btn>
            <Btn
              label={t('toolbar.italic')}
              kbd="Ctrl+I"
              pressed={state.italic}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <Italic size={16} />
            </Btn>
            <Btn
              label={t('toolbar.underline')}
              kbd="Ctrl+U"
              pressed={state.underline}
              onClick={() => editor.chain().focus().toggleUnderline().run()}
            >
              <Underline size={16} />
            </Btn>
            <Btn
              label={t('toolbar.strike')}
              kbd="Ctrl+Shift+S"
              pressed={state.strike}
              onClick={() => editor.chain().focus().toggleStrike().run()}
            >
              <Strikethrough size={16} />
            </Btn>
            <Btn
              label={t('toolbar.code')}
              kbd="Ctrl+E"
              pressed={state.code}
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              <Code size={16} />
            </Btn>
            <Sep />
            <Btn
              label={t('toolbar.link')}
              kbd="Ctrl+Shift+K"
              pressed={!!state.link}
              onClick={() => setMode('link')}
            >
              <Link2 size={16} />
            </Btn>
            <Btn
              label={t('toolbar.color')}
              pressed={!!(state.color || state.bg)}
              onClick={() => setMode('color')}
            >
              <Palette size={16} />
            </Btn>
            <Btn
              label={t('toolbar.comment')}
              kbd="Ctrl+Shift+M"
              disabled={!services.onComment}
              onClick={() => startInlineComment(editor, services, t)}
            >
              <MessageSquare size={16} />
            </Btn>
          </>
        )}
      </div>
    </BubbleMenu>
  );
}

const Sep = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-line" />;

function Btn({
  label,
  kbd,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  kbd?: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={kbd ? `${label} (${keyLabel(kbd)})` : label}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="inline-flex size-7 items-center justify-center rounded-sm text-secondary hover:bg-muted hover:text-primary disabled:opacity-40 aria-pressed:bg-mention aria-pressed:text-link focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span aria-hidden className="inline-flex">
        {children}
      </span>
    </button>
  );
}

function LinkInput({
  editor,
  current,
  onDone,
}: {
  editor: Editor;
  current: string | null;
  onDone: () => void;
}) {
  const { t } = useEditorServices();
  const [value, setValue] = useState(current ?? '');
  const [error, setError] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const apply = () => {
    const v = value.trim();
    const href = /^(https?:|mailto:|\/|#)/i.test(v) ? v : `https://${v}`;
    if (!v) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      onDone();
      return;
    }
    if (!isAllowedHref(href)) {
      setError(true);
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    onDone();
  };
  return (
    <form
      className="flex items-center gap-1 px-1"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <input
        ref={ref}
        value={value}
        aria-label={t('toolbar.link')}
        aria-invalid={error || undefined}
        aria-describedby={error ? 'libro-link-err' : undefined}
        placeholder={t('link.placeholder')}
        onChange={(e) => {
          setValue(e.target.value);
          setError(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
        }}
        className="h-7 w-[220px] rounded-sm border border-line-strong bg-canvas px-2 text-ui-body-sm text-primary focus-visible:outline-2 focus-visible:outline-focus"
      />
      <button
        type="submit"
        className="h-7 rounded-sm bg-action-primary px-2 text-ui-caption font-semibold text-on-brand hover:bg-action-primary-hover"
      >
        {t('link.apply')}
      </button>
      {current && (
        <button
          type="button"
          onClick={() => {
            editor.chain().focus().extendMarkRange('link').unsetLink().run();
            onDone();
          }}
          className="h-7 rounded-sm px-2 text-ui-caption text-secondary hover:bg-muted"
        >
          {t('link.remove')}
        </button>
      )}
      {error && (
        <span id="libro-link-err" role="alert" className="sr-only">
          {t('link.invalid')}
        </span>
      )}
    </form>
  );
}

function ColorPicker({
  editor,
  current,
  onDone,
}: {
  editor: Editor;
  current: { color: string | null; bg: string | null };
  onDone: () => void;
}) {
  const { t } = useEditorServices();
  const setText = (c: string | null) => {
    const chain = editor.chain().focus();
    (c
      ? chain.setMark('textStyle', { color: c })
      : chain.setMark('textStyle', { color: null }).removeEmptyTextStyle()
    ).run();
  };
  const setBg = (c: string | null) => {
    const chain = editor.chain().focus();
    (c ? chain.setHighlight({ color: c }) : chain.unsetHighlight()).run();
  };
  const sw =
    'inline-flex size-6 items-center justify-center rounded-xs border border-line text-ui-caption font-semibold focus-visible:outline-2 focus-visible:outline-focus aria-pressed:ring-2 aria-pressed:ring-focus';
  return (
    <div className="flex flex-col gap-1 p-1" onMouseDown={(e) => e.preventDefault()}>
      <div role="group" aria-label={t('color.text')} className="flex gap-0.5">
        <button
          type="button"
          aria-label={t('color.default')}
          aria-pressed={!current.color}
          className={sw}
          onClick={() => setText(null)}
        >
          A
        </button>
        {BLOCK_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`${t(COLOR_LABEL[c])} ${t('color.text')}`}
            aria-pressed={current.color === c}
            className={sw}
            style={{ color: `var(--block-${c})` }}
            onClick={() => setText(c)}
          >
            A
          </button>
        ))}
      </div>
      <div role="group" aria-label={t('color.background')} className="flex gap-0.5">
        <button
          type="button"
          aria-label={t('color.default')}
          aria-pressed={!current.bg}
          className={sw}
          onClick={() => setBg(null)}
        >
          A
        </button>
        {BLOCK_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`${t(COLOR_LABEL[c])} ${t('color.background')}`}
            aria-pressed={current.bg === c}
            className={sw}
            style={{ background: `var(--block-${c}-bg)` }}
            onClick={() => setBg(c)}
          >
            A
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onDone}
        className="h-6 self-end rounded-xs px-2 text-ui-caption text-secondary hover:bg-muted"
      >
        {t('color.done')}
      </button>
    </div>
  );
}
