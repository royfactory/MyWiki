import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { ReactRenderer } from '@tiptap/react';
import { exitSuggestion, Suggestion, type SuggestionProps } from '@tiptap/suggestion';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import {
  applyBlock,
  BLOCKS,
  filterBlocks,
  pushRecentBlock,
  readRecentBlocks,
  type BlockDef,
} from '../blocks.js';
import { BlockIcon } from '../icons.js';
import { MENU_ITEM, MENU_ITEM_ACTIVE } from '../announce.js';
import type { Translate } from '../messages.js';
import { menuHost } from '../menu-host.js';

// BLK-02 슬래시 명령: 빈 줄이나 공백 뒤 `/` → 블록 메뉴. ↑↓ 고르기, Enter 넣기, Esc 닫기,
// 일치 없음 + 공백 2번이면 닫는다. 한글 조합 중(isComposing)에는 Enter가 항목을 고르지 않는다.
// 접근성: 메뉴는 listbox/option, 편집 영역에 aria-activedescendant·aria-controls·aria-expanded

export const SLASH_KEY = new PluginKey('libroSlash');
export const SLASH_LISTBOX_ID = 'libro-slash-listbox';

export interface SlashItem extends BlockDef {
  recent?: boolean;
}

export interface SlashOptions {
  t: Translate;
  /** 웹 서비스가 있는 블록만 보인다 */
  available: (b: BlockDef) => boolean;
  /** 업로드·하위 페이지처럼 웹이 처리하는 블록 */
  onSpecial: (editor: Editor, id: string, range: Range) => void;
}

export function slashItems(
  query: string,
  opts: Pick<SlashOptions, 't' | 'available'>,
): SlashItem[] {
  const all = BLOCKS.filter(opts.available);
  const label = (b: BlockDef) => opts.t(b.label);
  if (query) return filterBlocks(all, query, label);
  const recent = readRecentBlocks()
    .map((id) => all.find((b) => b.id === id))
    .filter((b): b is BlockDef => !!b)
    .map((b) => ({ ...b, recent: true }));
  return [...recent, ...all];
}

export const SlashCommand = Extension.create<SlashOptions>({
  name: 'libroSlash',
  addOptions() {
    return {
      t: (k) => k,
      available: () => true,
      onSpecial: () => {},
    };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: SLASH_KEY,
        char: '/',
        // 빈 줄이나 공백 뒤 (allowedPrefixes 기본 [' ']) — "제목 1"처럼 띄어 쓴 검색도 받는다
        allowSpaces: true,
        allow: ({ editor }) => !editor.isActive('codeBlock'),
        items: ({ query }) => slashItems(query, opts),
        command: ({ editor, range, props }) => {
          pushRecentBlock(props.id);
          if (props.needs) opts.onSpecial(editor, props.id, range);
          else applyBlock(editor, props.id, range);
        },
        render: () => {
          let renderer: ReactRenderer<SlashMenuHandle, SlashMenuProps> | null = null;
          let unmount: (() => void) | null = null;
          const setAria = (editor: Editor, active: string | null) => {
            const dom = editor.view.dom;
            if (active) {
              dom.setAttribute('aria-controls', SLASH_LISTBOX_ID);
              dom.setAttribute('aria-expanded', 'true');
              dom.setAttribute('aria-autocomplete', 'list');
              dom.setAttribute('aria-activedescendant', active);
            } else {
              dom.removeAttribute('aria-controls');
              dom.removeAttribute('aria-activedescendant');
              dom.removeAttribute('aria-expanded');
              dom.removeAttribute('aria-autocomplete');
            }
          };
          const toProps = (p: SuggestionProps<SlashItem, SlashItem>): SlashMenuProps => ({
            items: p.items,
            query: p.query,
            t: opts.t,
            onSelect: (item) => p.command(item),
            onActive: (id) => setAria(p.editor, id),
          });
          return {
            onStart: (p) => {
              renderer = new ReactRenderer(SlashMenuList, { props: toProps(p), editor: p.editor });
              const el = renderer.element as HTMLElement;
              el.style.position = 'absolute';
              el.style.zIndex = '50';
              menuHost(p.editor.view.dom).appendChild(el);
              unmount = p.mount(el);
            },
            onUpdate: (p) => {
              // 일치 없음 + 공백 2번 → 닫는다
              if (!p.items.length && / {2}$/.test(p.query)) {
                exitSuggestion(p.editor.view, SLASH_KEY);
                return;
              }
              renderer?.updateProps(toProps(p));
            },
            onKeyDown: ({ event }) => {
              if (event.isComposing || event.keyCode === 229) return false;
              if (event.key === 'Escape') {
                exitSuggestion(renderer!.editor.view, SLASH_KEY);
                return true;
              }
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit: (p) => {
              setAria(p.editor, null);
              unmount?.();
              renderer?.element.remove();
              renderer?.destroy();
              renderer = null;
            },
          };
        },
      }),
    ];
  },
});

export interface SlashMenuProps {
  items: SlashItem[];
  query: string;
  t: Translate;
  onSelect: (item: SlashItem) => void;
  onActive: (optionId: string | null) => void;
}
export interface SlashMenuHandle {
  onKeyDown: (e: KeyboardEvent) => boolean;
}

const optionId = (i: number) => `libro-slash-opt-${i}`;
const GROUP_LABEL = {
  basic: 'slash.groupBasic',
  media: 'slash.groupMedia',
  advanced: 'slash.groupAdvanced',
  database: 'slash.groupDatabase',
} as const;

/** 06 §5.3 슬래시 메뉴: 폭 320px, 최대 높이 360px, 항목 48px, 선택 항목 bg.muted + 왼쪽 2px 막대 */
export const SlashMenuList = forwardRef<SlashMenuHandle, SlashMenuProps>(function SlashMenuList(
  { items, query, t, onSelect, onActive },
  ref,
) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [query, items.length]);
  useEffect(() => {
    onActive(items.length ? optionId(active) : null);
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [active, items.length, onActive]);
  useImperativeHandle(ref, () => ({
    onKeyDown: (e) => {
      if (!items.length) return false;
      if (e.key === 'ArrowDown') {
        setActive((a) => (a + 1) % items.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        setActive((a) => (a - 1 + items.length) % items.length);
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const it = items[active];
        if (it) onSelect(it);
        return true;
      }
      return false;
    },
  }));

  let lastGroup: string | null = null;
  return (
    <div
      className="w-[320px] overflow-hidden rounded-lg bg-canvas text-primary shadow-menu"
      // 포커스는 편집 영역에 남는다. 마우스로 고를 때 포커스를 뺏지 않는다
      onMouseDown={(e) => e.preventDefault()}
    >
      <ul
        id={SLASH_LISTBOX_ID}
        role="listbox"
        aria-label={t('slash.label')}
        className="max-h-[360px] overflow-y-auto p-1"
      >
        {items.map((it, i) => {
          const group = it.recent ? 'recent' : it.group;
          const header =
            group !== lastGroup ? (
              <li
                key={`g-${group}-${i}`}
                role="presentation"
                className="px-2 pt-2 pb-1 text-ui-caption font-semibold text-tertiary"
              >
                {group === 'recent' ? t('slash.groupRecent') : t(GROUP_LABEL[it.group])}
              </li>
            ) : null;
          lastGroup = group;
          return [
            header,
            <li
              key={`${group}-${it.id}`}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => onSelect(it)}
              className={`${MENU_ITEM} h-12 gap-3 ${i === active ? MENU_ITEM_ACTIVE : ''}`}
            >
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-sm border border-line bg-canvas text-secondary">
                <BlockIcon name={it.icon} size={20} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-ui-body text-primary">{t(it.label)}</span>
                <span
                  className={`block truncate text-ui-caption ${i === active ? 'text-secondary' : 'text-tertiary'}`}
                >
                  {t(it.desc)}
                </span>
              </span>
            </li>,
          ];
        })}
        {!items.length && (
          <li className="px-3 py-3 text-ui-body text-tertiary">{t('slash.empty')}</li>
        )}
      </ul>
      <p aria-live="polite" className="sr-only">
        {items.length ? t('slash.count', { n: items.length }) : t('slash.empty')}
      </p>
    </div>
  );
});
