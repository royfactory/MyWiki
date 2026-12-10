import type { Editor, JSONContent } from '@tiptap/core';
import { EditorContent, ReactNodeViewRenderer, useEditor } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createExtensions, type CollabOptions } from '../schema/extensions.js';
import { ANNOUNCE_EVENT, blockLabelKey } from './announce.js';
import { MentionSuggest, requestPageLinkBlock } from './menus/MentionSuggest.js';
import { startInlineComment } from './comment-actions.js';
import { CommentHighlights } from './plugins/comments.js';
import { applyBlock } from './blocks.js';
import { BlockHandle, KeyboardBlockMenu } from './menus/BlockHandle.js';
import { PasteUrlMenu, type PastedUrl } from './menus/PasteUrlMenu.js';
import { SelectionToolbar } from './menus/SelectionToolbar.js';
import { SlashCommand } from './menus/SlashMenu.js';
import { createTranslate } from './messages.js';
import { scrollToBlock } from './plugins/block-link.js';
import { HighlightLoader } from './plugins/highlight-loader.js';
import { LibroKeymap } from './plugins/keymap.js';
import { LibroPaste } from './plugins/paste.js';
import { ToggleMemory } from './plugins/toggle-memory.js';
import { startUploads, UploadPlaceholders } from './plugins/upload.js';
import { EditorServicesProvider, type EditorServices } from './services.js';
import { BookmarkView } from './views/BookmarkView.js';
import { CalloutView } from './views/CalloutView.js';
import { CodeBlockView } from './views/CodeBlockView.js';
import { DatabaseViewBlock, dbStopEvent } from './views/DatabaseViewBlock.js';
import { FileView } from './views/FileView.js';
import { ImageView } from './views/ImageView.js';
import { MentionView } from './views/MentionView.js';
import { PageRefView } from './views/PageRefView.js';
import { TocView } from './views/TocView.js';

export interface LibroEditorProps {
  services: EditorServices;
  /** 첫 화면 내용(GET /pages/:id의 contentJson). collab이 있으면 Yjs 문서가 이긴다(04 §8.2) */
  content?: JSONContent | null;
  editable?: boolean;
  collab?: CollabOptions;
  /** 편집 영역의 접근 가능한 이름 */
  ariaLabel: string;
  className?: string;
  /** 열 때 스크롤할 블록 (#b-<blockId>) */
  focusBlockId?: string | null;
  onReady?: (editor: Editor) => void;
  onUpdate?: (editor: Editor) => void;
}

const NODE_VIEWS = {
  codeBlock: () => ReactNodeViewRenderer(CodeBlockView),
  image: () => ReactNodeViewRenderer(ImageView),
  file: () => ReactNodeViewRenderer(FileView),
  pageRef: () => ReactNodeViewRenderer(PageRefView),
  mention: () => ReactNodeViewRenderer(MentionView, { as: 'span' }),
  toc: () => ReactNodeViewRenderer(TocView),
  callout: () => ReactNodeViewRenderer(CalloutView),
  bookmark: () => ReactNodeViewRenderer(BookmarkView),
  databaseView: () =>
    ReactNodeViewRenderer(DatabaseViewBlock, {
      stopEvent: dbStopEvent,
      ignoreMutation: () => true,
    }),
};

/**
 * 세아리브로 블록 편집기 (BLK-01~10). 블록 핸들·블록 메뉴·슬래시 명령·선택 툴바·붙여넣기·업로드·단축키.
 * 스타일: '@libro/editor/styles/doc.css' (.libro-doc)
 */
export function LibroEditor({
  services,
  content,
  editable = true,
  collab,
  ariaLabel,
  className,
  focusBlockId,
  onReady,
  onUpdate,
}: LibroEditorProps) {
  const t = useMemo(() => createTranslate(services.lang), [services.lang]);
  const [announce, setAnnounce] = useState('');
  const [linkRequest, setLinkRequest] = useState(0);
  const [kbMenu, setKbMenu] = useState<number | null>(null);
  const [pastedUrl, setPastedUrl] = useState<PastedUrl | null>(null);
  const closePasted = useCallback(() => setPastedUrl(null), []);
  const svc = useRef(services);
  svc.current = services;
  const editorRef = useRef<Editor | null>(null);

  const upload = useCallback(
    (files: File[], pos: number) => {
      const ed = editorRef.current;
      if (!ed) return;
      startUploads(
        ed,
        files,
        pos,
        (f, p, s) => svc.current.uploadFile(f, p, s),
        (f, err) => {
          const code = (err as { code?: string } | null)?.code;
          svc.current.notify(
            `${code === 'FILE_TOO_LARGE' ? t('upload.tooLarge') : t('upload.failed')}: ${f.name}`,
            'danger',
          );
        },
      );
    },
    [t],
  );

  const pickFiles = useCallback(
    (accept: string, pos: number) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = true;
      input.onchange = () => {
        const files = [...(input.files ?? [])];
        if (files.length) upload(files, pos);
      };
      input.click();
    },
    [upload],
  );

  const extensions = useMemo(
    () => [
      ...createExtensions({
        ...(collab ? { collab } : {}),
        nodeViews: NODE_VIEWS,
        tableResizable: true,
        labels: { toggleOpen: t('toggle.open'), toggleClose: t('toggle.close') },
        placeholder: ({ node, pos }) => {
          if (node.type.name === 'heading') return t('placeholder.heading');
          if (node.type.name === 'detailsSummary') return t('block.toggle');
          // 06 §5.3 빈 토글 안의 첫 문단
          try {
            const parent = editorRef.current?.state.doc.resolve(pos).parent;
            if (parent?.type.name === 'detailsContent' && parent.childCount === 1)
              return t('placeholder.toggle');
          } catch {
            // 위치가 바뀌는 중이면 기본 문구
          }
          return t('placeholder.empty');
        },
      }),
      SlashCommand.configure({
        t,
        available: (b) =>
          b.needs === 'subpage'
            ? !!svc.current.createSubpage
            : b.needs === 'pageLink'
              ? !!svc.current.suggestMentions
              : b.needs === 'database'
                ? b.id === 'database'
                  ? !!svc.current.createDatabasePage
                  : !!svc.current.createInlineDatabase
                : true,
        onSpecial: (ed, id, range) => {
          ed.chain().focus().deleteRange(range).run();
          if (id === 'image') pickFiles('image/*', ed.state.selection.from);
          else if (id === 'file') pickFiles('*/*', ed.state.selection.from);
          else if (id === 'pageLink') {
            // [[ 페이지 링크 자동완성을 블록 모드로 연다
            requestPageLinkBlock();
            ed.chain().focus().insertContent('[[').run();
          } else if (id === 'subpage')
            void svc.current.createSubpage?.().then((pageId) => {
              if (pageId)
                ed.chain()
                  .focus()
                  .insertContent({ type: 'pageRef', attrs: { pageId, kind: 'subpage' } })
                  .run();
            });
          else if (id === 'database')
            void svc.current.createDatabasePage?.().then((pageId) => {
              if (pageId)
                ed.chain()
                  .focus()
                  .insertContent({ type: 'pageRef', attrs: { pageId, kind: 'subpage' } })
                  .run();
            });
          else if (id === 'dbTable' || id === 'dbBoard') {
            // 블록을 먼저 넣을 자리를 기억해 둔다 (만드는 사이 다른 사람이 문서를 바꿔도 같은 자리 근처)
            const at = ed.state.selection.from;
            void svc.current
              .createInlineDatabase?.(id === 'dbBoard' ? 'board' : 'table')
              .then((r) => {
                if (!r || ed.isDestroyed) return;
                const pos = Math.min(at, ed.state.doc.content.size);
                ed.chain()
                  .focus()
                  .insertContentAt(pos, [
                    { type: 'databaseView', attrs: { databaseId: r.databaseId, viewId: r.viewId } },
                    { type: 'paragraph' },
                  ])
                  .run();
              })
              .catch(() => svc.current.notify(t('dbView.failed'), 'danger'));
          } else applyBlock(ed, id);
        },
      }),
      LibroKeymap.configure({
        onLink: () => setLinkRequest((n) => n + 1),
        onComment: () => editorRef.current && startInlineComment(editorRef.current, svc.current, t),
        onBlockMenu: (pos) => setKbMenu(pos),
        announce: (k, node) =>
          setAnnounce(
            k === 'blockSelected' && node
              ? t('a11y.blockSelected', { type: t(blockLabelKey(node)) })
              : t(
                  k === 'movedUp'
                    ? 'a11y.movedUp'
                    : k === 'movedDown'
                      ? 'a11y.movedDown'
                      : k === 'deleted'
                        ? 'a11y.deleted'
                        : k === 'duplicated' || k === 'blockSelected'
                          ? 'a11y.duplicated'
                          : (`a11y.table.${k}` as const),
                ),
          ),
      }),
      MentionSuggest.configure({
        t,
        lang: services.lang,
        pageLinks: true,
        suggest: (q, signal) =>
          svc.current.suggestMentions?.(q, signal) ??
          Promise.resolve({ users: [], pages: [], dates: [] }),
        notify: (m) => svc.current.notify(m),
        onCannotView: (u) =>
          svc.current.onMentionCannotView
            ? svc.current.onMentionCannotView(u)
            : svc.current.notify(t('mention.cannotView', { name: u.name })),
      }),
      CommentHighlights.configure({
        onOpen: (id) => svc.current.onOpenThread?.(id),
        hint: t('comment.openHint'),
      }),
      ToggleMemory.configure({ pageId: services.pageId }),
      UploadPlaceholders.configure({ t }),
      HighlightLoader,
      LibroPaste.configure({
        onUrl: (p) => setPastedUrl(p),
        onFiles: (files, pos) => upload(files, pos),
        internalPageId: (u) => svc.current.internalPageId(u),
        onTooLarge: () => svc.current.notify(t('paste.tooLarge'), 'danger'),
      }),
    ],
    // 공동 편집 문서가 바뀌면 편집기를 새로 만든다
    [collab?.document, collab?.caret?.provider, services.pageId, t, pickFiles, upload],
  );

  const editor = useEditor(
    {
      extensions,
      content: collab ? undefined : (content ?? undefined),
      editable,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: ['libro-doc', className].filter(Boolean).join(' '),
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': ariaLabel,
          spellcheck: 'true',
        },
      },
      // 공동 편집 첫 동기화는 편집기를 만드는 중(=렌더 중)에 update를 낸다 → 렌더 밖에서 알린다(부모 setState 경고 방지)
      onUpdate: ({ editor: e }) => queueMicrotask(() => !e.isDestroyed && updateRef.current?.(e)),
    },
    [extensions],
  );

  // 메뉴·노드 뷰가 보내는 안내(announce.ts)를 aria-live로. 편집기 뷰가 붙기 전에 view에 손대지 않도록 감싸는 요소에서 받는다
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const on = (e: Event) => setAnnounce((e as CustomEvent<string>).detail);
    el.addEventListener(ANNOUNCE_EVENT, on);
    return () => el.removeEventListener(ANNOUNCE_EVENT, on);
  }, []);

  // 편집기가 준비되면 알린다 (onCreate 이벤트는 콜백이 붙기 전에 지나갈 수 있어 effect로)
  const updateRef = useRef(onUpdate);
  updateRef.current = onUpdate;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => {
    editorRef.current = editor;
    if (editor) readyRef.current?.(editor);
  }, [editor]);
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);
  useEffect(() => {
    if (!editor || !focusBlockId) return;
    // 공동 편집 동기화가 끝나 블록이 그려질 때까지 몇 번 다시 해 본다
    let tries = 0;
    const h = window.setInterval(() => {
      if (scrollToBlock(editor, focusBlockId) || ++tries > 20) window.clearInterval(h);
    }, 150);
    return () => window.clearInterval(h);
  }, [editor, focusBlockId]);

  return (
    <EditorServicesProvider services={services}>
      <div ref={wrapRef} className="libro-editor relative">
        <EditorContent editor={editor} />
        {editor && editable && (
          <>
            <BlockHandle editor={editor} />
            <SelectionToolbar editor={editor} linkRequest={linkRequest} />
            <KeyboardBlockMenu editor={editor} pos={kbMenu} onClose={() => setKbMenu(null)} />
            {pastedUrl && <PasteUrlMenu editor={editor} pasted={pastedUrl} onClose={closePasted} />}
          </>
        )}
        <p aria-live="polite" className="sr-only">
          {announce}
        </p>
      </div>
    </EditorServicesProvider>
  );
}
