import type { Editor } from '@tiptap/core';
import { ArrowDown, ArrowUp, Copy, Link2, MessageSquare, Palette, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BLOCK_COLOR_TYPES } from '../../schema/constants.js';
import { applyBlock, BLOCKS } from '../blocks.js';
import { BlockIcon } from '../icons.js';
import {
  blockAtPos,
  blockIdOf,
  deleteBlock,
  duplicateBlock,
  moveBlock,
} from '../plugins/block-ops.js';
import { canMoveTable, moveTableCommand, TABLE_MOVE_ANNOUNCE } from '../plugins/table-move.js';
import { announce, keyLabel, MENU_ITEM, MENU_ITEM_ACTIVE } from '../announce.js';
import { useEditorServices } from '../services.js';
import { BLOCK_COLORS, COLOR_LABEL } from './colors.js';

interface Action {
  key: string;
  label: string;
  group?: string;
  icon?: ReactNode;
  shortcut?: string;
  tone?: 'danger';
  /** 색 견본 (06 §2.5) */
  swatch?: { color?: string; bg?: string };
  run: () => void;
}

export interface BlockMenuProps {
  editor: Editor;
  pos: number;
  /** 메뉴를 붙일 기준 요소 (⋮⋮ 버튼). 없으면 블록 DOM */
  anchor: HTMLElement | null;
  onClose: (refocus: boolean) => void;
  /** 위·아래로 옮긴 뒤 블록의 새 위치 (핸들이 옛 위치를 붙잡고 있지 않게, QA B13) */
  onMoved?: (pos: number) => void;
}

const TURNABLE = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'details',
  'callout',
  'codeBlock',
  'listItem',
  'taskItem',
]);

/**
 * BLK-05 블록 메뉴: 맨 위 검색 입력 + 삭제·복제(Ctrl+D)·전환·색·블록 링크 복사·위아래 이동. 06 §5.3 폭 260px, 항목 32px.
 * 키보드: ↑↓ 이동, Enter 실행, Esc 닫고 편집 영역으로
 */
export function BlockMenu({ editor, pos, anchor, onClose, onMoved }: BlockMenuProps) {
  const { t, blockLinkUrl, notify, onComment } = useEditorServices();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });
  const block = blockAtPos(editor, pos);

  const actions = useMemo<Action[]>(() => {
    if (!block) return [];
    const done = (fn: () => void) => () => {
      fn();
      onClose(true);
    };
    const focusInside = () =>
      editor
        .chain()
        .setTextSelection(pos + 1)
        .run();
    const list: Action[] = [
      {
        key: 'delete',
        label: t('menu.delete'),
        icon: <Trash2 size={16} />,
        shortcut: 'Del',
        tone: 'danger',
        run: done(() => {
          deleteBlock(editor, block);
          announce(editor, t('a11y.deleted'));
        }),
      },
      {
        key: 'duplicate',
        label: t('menu.duplicate'),
        icon: <Copy size={16} />,
        shortcut: keyLabel('Ctrl+D'),
        run: done(() => {
          duplicateBlock(editor, block);
          announce(editor, t('a11y.duplicated'));
        }),
      },
    ];
    const id = blockIdOf(block.node);
    if (id && onComment)
      list.push({
        key: 'comment',
        label: t('menu.comment'),
        icon: <MessageSquare size={16} />,
        shortcut: keyLabel('Ctrl+Shift+M'),
        run: done(() => onComment({ kind: 'block', blockId: id })),
      });
    if (id)
      list.push({
        key: 'copyLink',
        label: t('menu.copyLink'),
        icon: <Link2 size={16} />,
        run: done(() => {
          void navigator.clipboard
            ?.writeText(blockLinkUrl(id))
            .then(() => notify(t('menu.linkCopied')));
        }),
      });
    list.push(
      {
        key: 'up',
        label: t('menu.moveUp'),
        icon: <ArrowUp size={16} />,
        shortcut: keyLabel('Ctrl+Shift+↑'),
        run: done(() => {
          const at = moveBlock(editor, block, -1);
          if (at !== null) {
            onMoved?.(at);
            announce(editor, t('a11y.movedUp'));
          }
        }),
      },
      {
        key: 'down',
        label: t('menu.moveDown'),
        icon: <ArrowDown size={16} />,
        shortcut: keyLabel('Ctrl+Shift+↓'),
        run: done(() => {
          const at = moveBlock(editor, block, 1);
          if (at !== null) {
            onMoved?.(at);
            announce(editor, t('a11y.movedDown'));
          }
        }),
      },
    );
    if (block.node.type.name === 'table') {
      const inTable = (cmd: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) =>
        done(() =>
          cmd(
            editor
              .chain()
              .focus()
              .setTextSelection(pos + 3),
          ).run(),
        );
      const tableCellAt = () => {
        const head = editor.state.selection.head;
        return head > pos && head < pos + block.node.nodeSize ? head : pos + 3;
      };
      list.push(
        {
          key: 't-row',
          group: t('block.table'),
          label: t('menu.table.addRowAfter'),
          run: inTable((c) => c.addRowAfter()),
        },
        {
          key: 't-col',
          group: t('block.table'),
          label: t('menu.table.addColumnAfter'),
          run: inTable((c) => c.addColumnAfter()),
        },
        {
          key: 't-drow',
          group: t('block.table'),
          label: t('menu.table.deleteRow'),
          run: inTable((c) => c.deleteRow()),
        },
        {
          key: 't-dcol',
          group: t('block.table'),
          label: t('menu.table.deleteColumn'),
          run: inTable((c) => c.deleteColumn()),
        },
        // BLK-08 행·열 이동: 커서가 이 표 안이면 그 셀, 아니면 첫 셀 기준. 단축키 Ctrl/Cmd+Alt+방향키
        ...(
          [
            ['up', 't-mru', 'menu.table.moveRowUp', '↑'],
            ['down', 't-mrd', 'menu.table.moveRowDown', '↓'],
            ['left', 't-mcl', 'menu.table.moveColumnLeft', '←'],
            ['right', 't-mcr', 'menu.table.moveColumnRight', '→'],
          ] as const
        )
          .filter(([dir]) => canMoveTable(editor.state, dir, tableCellAt()))
          .map(([dir, key, label, arrow]) => ({
            key,
            group: t('block.table'),
            label: t(label),
            shortcut: keyLabel(`Ctrl+Alt+${arrow}`),
            run: done(() => {
              if (moveTableCommand(dir, tableCellAt())(editor.state, editor.view.dispatch)) {
                editor.commands.focus();
                announce(editor, t(`a11y.table.${TABLE_MOVE_ANNOUNCE[dir]}`));
              }
            }),
          })),
        {
          key: 't-hrow',
          group: t('block.table'),
          label: t('menu.table.toggleHeaderRow'),
          run: inTable((c) => c.toggleHeaderRow()),
        },
        {
          key: 't-hcol',
          group: t('block.table'),
          label: t('menu.table.toggleHeaderColumn'),
          run: inTable((c) => c.toggleHeaderColumn()),
        },
      );
    }
    if (TURNABLE.has(block.node.type.name))
      for (const b of BLOCKS.filter((x) => x.turnInto))
        list.push({
          key: `turn-${b.id}`,
          group: t('menu.turnInto'),
          label: t(b.label),
          icon: <BlockIcon name={b.icon} size={16} />,
          run: done(() => {
            focusInside();
            applyBlock(editor, b.id);
            announce(editor, t('a11y.turnedInto', { type: t(b.label) }));
          }),
        });
    // 색: 텍스트 블록이면 블록 색, 콜아웃이면 배경
    const colorTarget =
      block.node.type.name === 'callout'
        ? 'callout'
        : (BLOCK_COLOR_TYPES as readonly string[]).includes(block.node.type.name)
          ? 'block'
          : null;
    if (colorTarget) {
      const setColor = (v: string | null) =>
        done(() => {
          const node = editor.state.doc.nodeAt(pos);
          if (!node) return;
          const attrs =
            colorTarget === 'callout'
              ? { ...node.attrs, color: v }
              : { ...node.attrs, blockColor: v };
          editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, attrs));
        });
      list.push({
        key: 'c-none',
        group: t('menu.color'),
        label: t('color.default'),
        icon: <Palette size={16} />,
        run: setColor(null),
      });
      if (colorTarget === 'block')
        for (const c of BLOCK_COLORS)
          list.push({
            key: `c-${c}`,
            group: t('menu.color'),
            label: `${t(COLOR_LABEL[c])} ${t('color.text')}`,
            swatch: { color: `var(--block-${c})` },
            run: setColor(c),
          });
      for (const c of BLOCK_COLORS)
        list.push({
          key: `cb-${c}`,
          group: t('menu.color'),
          label: `${t(COLOR_LABEL[c])} ${t('color.background')}`,
          swatch: { bg: `var(--block-${c}-bg)` },
          run: setColor(`${c}-bg`),
        });
    }
    return list;
    // block은 pos에서 매번 새로 읽는다 (메뉴가 열려 있는 동안 pos는 바뀌지 않는다)
  }, [editor, pos, t, block?.node, onMoved]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? actions.filter((a) => `${a.label} ${a.group ?? ''}`.toLowerCase().includes(q))
      : actions;
  }, [actions, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => input.current?.focus(), []);
  useLayoutEffect(() => {
    const ref = anchor ?? (editor.view.nodeDOM(pos) as HTMLElement | null);
    const r = ref?.getBoundingClientRect();
    const h = box.current?.offsetHeight ?? 360;
    if (!r) return;
    const top = r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4;
    setPlace({ top: top + window.scrollY, left: Math.max(8, r.left) + window.scrollX });
  }, [anchor, editor, pos]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  if (!block) return null;
  let lastGroup: string | undefined;
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={t('menu.label')}
      style={{ top: place.top, left: place.left }}
      className="absolute z-50 w-[260px] rounded-lg bg-canvas p-1 text-primary shadow-menu"
      // 11 포커스가 메뉴 밖으로 나가면 닫는다
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node | null)) onClose(false);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose(true);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActive((a) => (a + 1) % Math.max(1, shown.length));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActive((a) => (a - 1 + shown.length) % Math.max(1, shown.length));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          shown[active]?.run();
        }
      }}
    >
      <input
        ref={input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('menu.search')}
        aria-label={t('menu.search')}
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls="libro-block-menu-list"
        aria-activedescendant={shown[active] ? `libro-bm-${shown[active]!.key}` : undefined}
        className="mb-1 h-8 w-full rounded-sm border border-line bg-canvas px-2 text-ui-body text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-focus"
      />
      <p aria-live="polite" className="sr-only">
        {t('menu.results', { n: shown.length })}
      </p>
      <div
        id="libro-block-menu-list"
        role="listbox"
        aria-label={t('menu.label')}
        className="max-h-[320px] overflow-y-auto"
      >
        {shown.map((a, i) => {
          const header =
            a.group && a.group !== lastGroup ? (
              <div
                key={`g-${a.group}`}
                role="presentation"
                className="px-2 pt-2 pb-1 text-ui-caption font-semibold text-tertiary"
              >
                {a.group}
              </div>
            ) : null;
          lastGroup = a.group;
          return [
            header,
            <div
              key={a.key}
              id={`libro-bm-${a.key}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={a.run}
              className={`${MENU_ITEM} h-8 text-ui-body ${i === active ? MENU_ITEM_ACTIVE : ''} ${a.tone === 'danger' ? 'text-danger' : ''}`}
            >
              {a.swatch ? (
                <span
                  aria-hidden
                  className="inline-flex size-5 items-center justify-center rounded-xs border border-line text-ui-caption font-semibold"
                  style={{ color: a.swatch.color, background: a.swatch.bg }}
                >
                  A
                </span>
              ) : (
                <span
                  aria-hidden
                  className="inline-flex size-5 items-center justify-center text-secondary"
                >
                  {a.icon}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{a.label}</span>
              {a.shortcut && (
                <kbd
                  className={`font-sans text-ui-caption ${i === active ? 'text-secondary' : 'text-tertiary'}`}
                >
                  {a.shortcut}
                </kbd>
              )}
            </div>,
          ];
        })}
      </div>
    </div>,
    document.body,
  );
}
