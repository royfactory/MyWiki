import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { ReactRenderer } from '@tiptap/react';
import { PageIconImage } from '../views/PageIconImage.js';
import { exitSuggestion, Suggestion, type SuggestionProps } from '@tiptap/suggestion';
import type { MentionSuggestResponse } from '@libro/shared';
import { Calendar, FileText } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { MENU_ITEM, MENU_ITEM_ACTIVE } from '../announce.js';
import type { EditorLang, Translate } from '../messages.js';
import { menuHost } from '../menu-host.js';

// LINK-01~03 `@` 통합 자동완성(사람·페이지·날짜)과 `[[` 페이지 링크. 06 §5.3 폭 320px, 그룹(사람·페이지·날짜), 사람 행 아바타 24px + 이름 + 부서
// 볼 수 없는 사람(canView:false)은 "이 페이지를 볼 수 없습니다 · 공유하기" 안내를 붙인다(공유 대화상자는 M3)

export const MENTION_KEY = new PluginKey('libroMention');
export const PAGE_LINK_KEY = new PluginKey('libroPageLink');
const LISTBOX_ID = 'libro-mention-listbox';

export type MentionItem =
  | {
      type: 'user';
      id: string;
      name: string;
      department: string | null;
      avatarUrl: string | null;
      canView: boolean | null;
    }
  | {
      type: 'page';
      id: string;
      title: string;
      emoji: string | null;
      /** PAGE-02 업로드 이미지 아이콘 */
      iconFileId?: string | null;
      teamspace: string | null;
    }
  | { type: 'date'; date: string; kind: 'today' | 'tomorrow' | 'yesterday' | 'date' };

export interface MentionSuggestOptions {
  t: Translate;
  lang: EditorLang;
  /** GET /mentions/suggest (웹이 연결) */
  suggest: (q: string, signal: AbortSignal) => Promise<MentionSuggestResponse>;
  /** 날짜 후보를 받을까 (댓글 편집기에서는 사람·페이지만) */
  dates?: boolean;
  /** 고른 뒤 안내(볼 수 없는 사람 멘션 등) */
  notify?: (message: string) => void;
  /** 볼 수 없는 사람을 멘션했을 때 (웹이 "공유하기"가 있는 안내를 띄운다). 없으면 notify */
  onCannotView?: (user: { id: string; name: string }) => void;
}

export function toItems(
  r: MentionSuggestResponse,
  kinds: { users: boolean; pages: boolean; dates: boolean },
): MentionItem[] {
  return [
    ...(kinds.users
      ? r.users.map((u) => ({
          type: 'user' as const,
          id: u.id,
          name: u.name,
          department: u.department,
          avatarUrl: u.avatarUrl,
          canView: u.canView,
        }))
      : []),
    ...(kinds.pages
      ? r.pages.map((p) => ({
          type: 'page' as const,
          id: p.id,
          title: p.title,
          emoji: p.icon?.type === 'emoji' ? p.icon.value : null,
          iconFileId: p.icon?.type === 'file' ? p.icon.fileId : null,
          teamspace: p.teamspace?.name ?? null,
        }))
      : []),
    ...(kinds.dates
      ? r.dates.map((d) => ({ type: 'date' as const, date: d.date, kind: d.kind }))
      : []),
  ];
}

/** 날짜 표시 (사용자 언어). 값은 날짜뿐이라 시간대에 따라 하루가 밀리지 않게 UTC로 그린다 */
export const formatMentionDate = (date: string, lang: EditorLang) =>
  new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

/** 블록으로 넣을 페이지 링크(/페이지 링크)를 기다리는 중 */
let pendingBlockLink = false;
export const requestPageLinkBlock = () => {
  pendingBlockLink = true;
};

function insertItem(
  editor: Editor,
  range: Range,
  item: MentionItem,
  o: MentionSuggestOptions,
  asBlock: boolean,
) {
  const chain = editor.chain().focus().deleteRange(range);
  if (item.type === 'page' && asBlock) {
    chain.insertContent({ type: 'pageRef', attrs: { pageId: item.id, kind: 'link' } }).run();
    return;
  }
  const node =
    item.type === 'user'
      ? { type: 'mention', attrs: { kind: 'user', id: item.id, label: item.name } }
      : item.type === 'page'
        ? { type: 'mention', attrs: { kind: 'page', id: item.id, label: item.title } }
        : { type: 'mention', attrs: { kind: 'date', date: item.date, label: item.date } };
  chain.insertContent([node, { type: 'text', text: ' ' }]).run();
  if (item.type === 'user' && item.canView === false) {
    if (o.onCannotView) o.onCannotView({ id: item.id, name: item.name });
    else o.notify?.(o.t('mention.cannotView', { name: item.name }));
  }
}

function makePlugin(editor: Editor, o: MentionSuggestOptions, mode: 'mention' | 'pageLink') {
  let abort: AbortController | null = null;
  return Suggestion<MentionItem, MentionItem>({
    editor,
    pluginKey: mode === 'mention' ? MENTION_KEY : PAGE_LINK_KEY,
    char: mode === 'mention' ? '@' : '[[',
    allowSpaces: true,
    allow: ({ editor: e }) => !e.isActive('codeBlock'),
    items: async ({ query }) => {
      abort?.abort();
      abort = new AbortController();
      try {
        const r = await o.suggest(query.trim(), abort.signal);
        return toItems(
          r,
          mode === 'mention'
            ? { users: true, pages: true, dates: o.dates !== false }
            : { users: false, pages: true, dates: false },
        );
      } catch {
        return [];
      }
    },
    command: ({ editor: e, range, props }) => {
      const asBlock = mode === 'pageLink' && pendingBlockLink;
      pendingBlockLink = false;
      insertItem(e, range, props, o, asBlock);
    },
    render: () => {
      let renderer: ReactRenderer<ListHandle, ListProps> | null = null;
      let unmount: (() => void) | null = null;
      const aria = (e: Editor, active: string | null) => {
        const dom = e.view.dom;
        if (active) {
          dom.setAttribute('aria-controls', LISTBOX_ID);
          dom.setAttribute('aria-expanded', 'true');
          dom.setAttribute('aria-autocomplete', 'list');
          dom.setAttribute('aria-activedescendant', active);
        } else {
          for (const a of [
            'aria-controls',
            'aria-expanded',
            'aria-autocomplete',
            'aria-activedescendant',
          ])
            dom.removeAttribute(a);
        }
      };
      const props = (p: SuggestionProps<MentionItem, MentionItem>): ListProps => ({
        items: p.items,
        loading: p.loading,
        t: o.t,
        lang: o.lang,
        title: mode === 'mention' ? o.t('mention.label') : o.t('pageLink.label'),
        onSelect: (it) => p.command(it),
        onActive: (id) => aria(p.editor, id),
      });
      return {
        onStart: (p) => {
          renderer = new ReactRenderer(MentionList, { props: props(p), editor: p.editor });
          const el = renderer.element as HTMLElement;
          el.style.position = 'absolute';
          el.style.zIndex = '50';
          menuHost(p.editor.view.dom).appendChild(el);
          unmount = p.mount(el);
        },
        onUpdate: (p) => {
          if (!p.items.length && !p.loading && / {2}$/.test(p.query)) {
            exitSuggestion(p.editor.view, mode === 'mention' ? MENTION_KEY : PAGE_LINK_KEY);
            return;
          }
          renderer?.updateProps(props(p));
        },
        onKeyDown: ({ event }) => {
          if (event.isComposing || event.keyCode === 229) return false;
          if (event.key === 'Escape') {
            pendingBlockLink = false;
            exitSuggestion(renderer!.editor.view, mode === 'mention' ? MENTION_KEY : PAGE_LINK_KEY);
            return true;
          }
          return renderer?.ref?.onKeyDown(event) ?? false;
        },
        onExit: (p) => {
          aria(p.editor, null);
          unmount?.();
          renderer?.element.remove();
          renderer?.destroy();
          renderer = null;
        },
      };
    },
  });
}

export const MentionSuggest = Extension.create<MentionSuggestOptions & { pageLinks: boolean }>({
  name: 'libroMentionSuggest',
  addOptions() {
    return {
      t: (k) => k,
      lang: 'ko',
      suggest: async () => ({ users: [], pages: [], dates: [] }),
      pageLinks: true,
    };
  },
  addProseMirrorPlugins() {
    const plugins = [makePlugin(this.editor, this.options, 'mention')];
    if (this.options.pageLinks) plugins.push(makePlugin(this.editor, this.options, 'pageLink'));
    return plugins;
  },
});

interface ListProps {
  items: MentionItem[];
  loading: boolean;
  t: Translate;
  lang: EditorLang;
  title: string;
  onSelect: (it: MentionItem) => void;
  onActive: (id: string | null) => void;
}
interface ListHandle {
  onKeyDown: (e: KeyboardEvent) => boolean;
}
const optId = (i: number) => `libro-mention-opt-${i}`;
const GROUP = {
  user: 'mention.groupUsers',
  page: 'mention.groupPages',
  date: 'mention.groupDates',
} as const;

/** 06 §5.3 멘션 자동완성: 폭 320px, 그룹(사람·페이지·날짜), 사람 행 아바타 24px + 이름 + 부서 */
const MentionList = forwardRef<ListHandle, ListProps>(function MentionList(
  { items, loading, t, lang, title, onSelect, onActive },
  ref,
) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [items]);
  useEffect(() => {
    onActive(items.length ? optId(active) : null);
    document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [active, items.length, onActive]);
  useImperativeHandle(ref, () => ({
    onKeyDown: (e) => {
      if (!items.length) return false;
      if (e.key === 'ArrowDown') setActive((a) => (a + 1) % items.length);
      else if (e.key === 'ArrowUp') setActive((a) => (a - 1 + items.length) % items.length);
      else if (e.key === 'Enter' || e.key === 'Tab') {
        const it = items[active];
        if (it) onSelect(it);
      } else return false;
      return true;
    },
  }));
  const groups = (['user', 'page', 'date'] as const)
    .map((type) => ({
      type,
      rows: items.map((it, i) => ({ it, i })).filter((r) => r.it.type === type),
    }))
    .filter((g) => g.rows.length);
  const sub = (i: number) => (i === active ? 'text-secondary' : 'text-tertiary');
  return (
    <div
      className="w-[320px] overflow-hidden rounded-lg bg-canvas text-primary shadow-menu"
      onMouseDown={(e) => e.preventDefault()}
    >
      <ul
        id={LISTBOX_ID}
        role="listbox"
        aria-label={title}
        aria-busy={loading || undefined}
        className="m-0 max-h-[360px] list-none overflow-y-auto p-1"
      >
        {groups.map((g) => (
          <li key={g.type} role="presentation">
            <div
              id={`${LISTBOX_ID}-${g.type}`}
              className="px-2 pt-2 pb-1 text-ui-caption font-semibold text-tertiary"
            >
              {t(GROUP[g.type])}
            </div>
            <ul
              role="group"
              aria-labelledby={`${LISTBOX_ID}-${g.type}`}
              className="m-0 list-none p-0"
            >
              {g.rows.map(({ it, i }) => {
                const label =
                  it.type === 'user'
                    ? it.name
                    : it.type === 'page'
                      ? it.title || t('pageRef.untitled')
                      : t(`date.${it.kind}`, { date: formatMentionDate(it.date, lang) });
                return (
                  <li
                    key={`${it.type}-${it.type === 'date' ? it.date : it.id}`}
                    id={optId(i)}
                    role="option"
                    aria-selected={i === active}
                    aria-label={
                      it.type === 'user'
                        ? [
                            label,
                            it.department,
                            it.canView === false ? t('mention.cannotViewShort') : null,
                          ]
                            .filter(Boolean)
                            .join(', ')
                        : label
                    }
                    onMouseEnter={() => setActive(i)}
                    onClick={() => onSelect(it)}
                    className={`${MENU_ITEM} min-h-11 py-1 ${i === active ? MENU_ITEM_ACTIVE : ''}`}
                  >
                    {it.type === 'user' ? (
                      <UserAvatar id={it.id} name={it.name} src={it.avatarUrl} />
                    ) : it.type === 'page' ? (
                      it.iconFileId ? (
                        <PageIconImage
                          fileId={it.iconFileId}
                          size={20}
                          className="mx-0.5"
                          fallback={
                            <FileText aria-hidden size={18} className="shrink-0 text-secondary" />
                          }
                        />
                      ) : it.emoji ? (
                        <span
                          aria-hidden
                          className="inline-flex size-6 items-center justify-center"
                        >
                          {it.emoji}
                        </span>
                      ) : (
                        <FileText aria-hidden size={18} className="shrink-0 text-secondary" />
                      )
                    ) : (
                      <Calendar aria-hidden size={18} className="shrink-0 text-secondary" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui-body">{label}</span>
                      {it.type === 'user' && it.department && (
                        <span className={`block truncate text-ui-caption ${sub(i)}`}>
                          {it.department}
                        </span>
                      )}
                      {it.type === 'user' && it.canView === false && (
                        <span className="block truncate text-ui-caption text-danger">
                          {t('mention.cannotViewShort')}
                        </span>
                      )}
                      {it.type === 'page' && it.teamspace && (
                        <span className={`block truncate text-ui-caption ${sub(i)}`}>
                          {it.teamspace}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {!items.length && (
        <p className="m-0 px-3 py-3 text-ui-body text-tertiary">
          {loading ? t('mention.loading') : t('mention.empty')}
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {loading
          ? t('mention.loading')
          : items.length
            ? t('mention.results', { n: items.length })
            : t('mention.empty')}
      </p>
    </div>
  );
});

/** 사람 행 아바타 24px: 서명 URL이 있으면 사진, 없거나 실패하면 이니셜 (06 §5.3) */
function UserAvatar({ id, name, src }: { id: string; name: string; src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed)
    return (
      <img
        src={src}
        alt=""
        width={24}
        height={24}
        onError={() => setFailed(true)}
        className="size-6 shrink-0 rounded-full object-cover"
      />
    );
  return (
    <span
      aria-hidden
      className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full ${COLLAB_BG[hash(id) % 8]} text-[10px] font-bold text-collab-label`}
    >
      {initials(name)}
    </span>
  );
}

// 06 §2.4 아바타 색 (@libro/ui Avatar와 같은 해시·순서). Tailwind가 찾을 수 있게 클래스 이름을 그대로 적는다
const COLLAB_BG = [
  'bg-collab-1',
  'bg-collab-2',
  'bg-collab-3',
  'bg-collab-4',
  'bg-collab-5',
  'bg-collab-6',
  'bg-collab-7',
  'bg-collab-8',
];

function hash(s: string) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
function initials(name: string) {
  const v = name.trim();
  if (!v) return '?';
  return /[가-힣]/.test(v) ? [...v.replace(/\s/g, '')].slice(-2).join('') : v[0]!.toUpperCase();
}
