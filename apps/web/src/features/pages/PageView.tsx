import { consumeJustCreated } from '../tree/actions';
import { useIoDialogs } from '../io/common';
import { toMarkdown } from '@libro/editor';
import {
  blockIdFromHash,
  LibroEditor,
  setCommentMarks,
  DRAFT_ID,
  type CommentMark,
} from '@libro/editor/react';
import type { PageDto } from '@libro/shared';
import { cn, collabColorIndex, Skeleton } from '@libro/ui';
import type { Editor } from '@libro/editor/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useThreads } from '../../api/comments';
import { qk } from '../../api/keys';
import { usePage, visitPage } from '../../api/pages';
import { useResolvedPage } from '../../api/pageRefs';
import { TrashPageView } from '../trash/TrashPageView';
import { VersionsPanel } from '../versions/VersionsPanel';
import { useQueryClient } from '@tanstack/react-query';
import { usePanelSlot } from '../../stores/chrome';
import { useUi } from '../../stores/ui';
import { CommentsPanel, MarginThreads, PageComments } from '../comments/CommentsViews';
import { useCommentsUi } from '../comments/store';
import { PresenceText } from '../presence/Presence';
import { Backlinks } from './Backlinks';
import { CollabBanners } from './CollabBanners';
import { t } from '../../i18n';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { subscribePages } from '../../realtime/useRealtimeConnection';
import { useActiveDoc } from '../../stores/blockDrag';
import { useSession } from '../../stores/session';
import { useCurrentPage, useTreeStore } from '../../stores/tree';
import { NotFoundPage } from '../errors/NotFoundPage';
import { CollabTitle } from './CollabTitle';
import { usePageEditorServices } from './editorServices';
import { PageCover, PageHeaderButtons, PageIconView, PageMeta } from './PageHeader';
import { usePageFavicon } from './PageIconGlyph';
import { PageTopBar } from './PageTopBar';
import { saveStatus, useLostLocalCopy, useCollab } from './useCollab';
import { isKnownDatabase, prefetchDatabase } from '../../api/databases';
import { findTreeItem } from '../../api/tree-cache';
import { DatabaseView } from '../database/DatabaseView';
import { RowProperties } from '../database/RowProperties';
import { RowPeekHost } from '../database/RowPeek';

/** /p/:pageId (PAGE-02·05·06, BLK, COL-01) */
export function PageView() {
  const { pageId = '' } = useParams();
  const qc = useQueryClient();
  // DB-03 첫 화면: DB 페이지로 알려진 id(트리·페이지 캐시·전에 연 DB)면 페이지 메타와 동시에 DB·첫 행을 받는다
  useEffect(() => {
    const kind = qc.getQueryData<PageDto>(qk.page(pageId))?.kind ?? findTreeItem(qc, pageId)?.kind;
    if (pageId && (kind === 'database' || (kind === undefined && isKnownDatabase(pageId))))
      void prefetchDatabase(qc, pageId);
  }, [qc, pageId]);
  const page = usePage(pageId);
  const notFound =
    page.error instanceof ApiError && (page.error.status === 404 || page.error.status === 403);
  if (notFound) return <TrashOrNotFound pageId={pageId} />;
  if (page.isError) return <NotFoundPage />;
  if (!page.data) return <PageSkeleton />;
  return <PageScreen key={page.data.id} page={page.data} />;
}

/** 404: 휴지통에 있고 복원할 수 있으면 휴지통 화면(배너 + 읽기 전용), 아니면 같은 404 (VER-04, PERM-06) */
function TrashOrNotFound({ pageId }: { pageId: string }) {
  const r = useResolvedPage(pageId);
  // COL-03 페이지 메타가 먼저 404가 돼 편집 화면이 내려가도, 이 기기의 저장 못 한 변경은 복사할 수 있게
  const me = useSession((s) => s.me);
  const localCopy = useLostLocalCopy(pageId, me?.id, true);
  if (r.isPending || localCopy === undefined) return <PageSkeleton />;
  if (r.data?.state === 'trashed' && r.data.canRestore) return <TrashPageView pageId={pageId} />;
  return <NotFoundPage canRequestAccess pageId={pageId} localCopy={localCopy} />;
}

function PageSkeleton() {
  return (
    <div aria-busy="true" className="mx-auto w-full max-w-[calc(var(--doc-width)+48px)] px-6 pt-24">
      <span className="sr-only" role="status">
        {t('app.loading')}
      </span>
      <Skeleton width="55%" height={36} />
      <div className="mt-8 flex flex-col gap-3">
        <Skeleton width="90%" />
        <Skeleton width="80%" />
        <Skeleton width="85%" />
      </div>
    </div>
  );
}

/**
 * 제목에서 Enter → 본문 맨 앞. Tiptap focus 명령은 다음 프레임에 포커스를 옮겨 그 사이에 친 글자가 제목에 들어간다 →
 * 먼저 그 자리에서 바로 포커스한다
 */
function focusBodyStart(editor: Editor | null) {
  if (!editor) return;
  editor.view.focus();
  editor.commands.setTextSelection(1);
}

const canEditPage = (p: PageDto) =>
  p.allowedActions.includes('page.edit') && p.readOnlyReason === null;

/**
 * 페이지 화면. embedded = DB-06 행 사이드 피크·가운데 모달 안(상단 바·현재 페이지 표시·댓글 여백 없이).
 * kind=database면 본문 자리에 DB 보기, kind=row면 제목 아래에 속성 목록
 */
export function PageScreen({ page, embedded = false }: { page: PageDto; embedded?: boolean }) {
  const [freshPage] = useState(() => consumeJustCreated(page.id));
  const loc = useLocation();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const me = useSession((s) => s.me);
  const services = usePageEditorServices(page);
  const user = useMemo(() => (me ? { id: me.id, name: me.name } : null), [me]);
  const { handle, state, ready, dismiss } = useCollab(page.id, user, true);
  const editorRef = useRef<Editor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [empty, setEmpty] = useState(false);
  const editable = canEditPage(page) && !state.readOnly && !state.tooLarge;
  // PAGE-01 QA B1: 방금 만든 빈 제목 페이지는 서버 동기화(약 1초) 전에도 로컬 Y.Doc으로 제목을 바로 편집한다.
  // 서버 제목이 비어 있으니 연결 뒤 병합해도 결과가 같고, 그동안 친 글자도 잃지 않는다
  const titleReady = ready || (freshPage && !page.title && !!handle);
  const focusBlockId = blockIdFromHash(loc.hash);
  const threads = useThreads(page.id).data;
  const commentsUi = useCommentsUi();
  const panel = useUi((s) => s.rightPanel);
  const panelSlot = usePanelSlot((s) => s.el);
  // 06 §4.1 인라인 댓글 여백: 본문 오른쪽 280px 카드는 화면이 넓을 때만(그 밖에는 우측 패널)
  const articleRef = useRef<HTMLElement>(null);
  const wideMargin = useWidth(articleRef) >= 1240;
  useDocumentTitle(page.title || t('page.untitled'), undefined, !embedded);
  usePageFavicon(page.icon, !embedded);
  const isDb = page.kind === 'database';
  const titleId = embedded ? 'peek-page-title' : 'page-title';

  // 최근 방문(PAGE-07), 이벤트 구독(댓글·DB 세부), 현재 페이지 강조·경로 자동 펼침(PAGE-03)
  useEffect(() => {
    void visitPage(page.id);
    return subscribePages([page.id]);
  }, [page.id]);
  useEffect(() => {
    if (embedded) return;
    const root = page.breadcrumb.root;
    const rootKey =
      root.type === 'teamspace' ? `ts:${root.id}` : root.type === 'private' ? 'private' : 'shared';
    const ancestors = page.breadcrumb.items
      .filter((i): i is Extract<typeof i, { hidden: false }> => !i.hidden)
      .map((i) => i.id)
      .filter((id) => id !== page.id);
    useCurrentPage.setState({ pageId: page.id, ancestors, rootKey });
    useTreeStore.getState().expandMany([rootKey, ...ancestors]);
    return () => useCurrentPage.setState({ pageId: null, ancestors: [], rootKey: null });
  }, [page.id, page.breadcrumb, embedded]);

  // BLK-06 사이드바로 블록을 옮길 때 저장 완료를 기다릴 수 있게
  useEffect(() => {
    if (!handle || embedded) return;
    useActiveDoc.setState({ pageId: page.id, waitSaved: handle.waitSaved });
    return () => useActiveDoc.setState({ pageId: null, waitSaved: null });
  }, [handle, page.id, embedded]);

  // BLK-09 저장되지 않은 변경이 있으면 탭을 닫을 때 확인
  useEffect(() => {
    if (state.unsynced <= 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.unsynced]);

  // CMT-01 알림·링크로 연 스레드 (?thread=)
  const threadParam = params.get('thread');
  useEffect(() => {
    if (!threadParam || embedded) return;
    useCommentsUi.getState().open(page.id, threadParam);
    if (!wideMargin) useUi.getState().setRightPanel('comments');
  }, [threadParam, page.id, wideMargin, embedded]);

  // CMT-01 스레드를 편집기에 표시(인라인 범위 강조·블록 표시)
  const activeThreadId = commentsUi.pageId === page.id ? commentsUi.activeThreadId : null;
  const draft = commentsUi.pageId === page.id ? commentsUi.draft : null;
  useEffect(() => {
    if (!editor || !threads) return;
    setCommentMarks(
      editor,
      threads
        .filter((x) => x.kind !== 'page' && x.anchor)
        .map((x) => ({
          id: x.id,
          kind: x.kind as 'inline' | 'block',
          anchor: x.anchor as CommentMark['anchor'],
          resolved: !!x.resolvedAt,
        }))
        // L5 작성 중인 새 스레드의 대상 범위도 보여 준다
        .concat(
          draft && draft.kind !== 'page'
            ? [
                draft.kind === 'inline'
                  ? { id: DRAFT_ID, kind: 'inline' as const, anchor: draft.anchor, resolved: false }
                  : {
                      id: DRAFT_ID,
                      kind: 'block' as const,
                      anchor: { blockId: draft.blockId },
                      resolved: false,
                    },
              ]
            : [],
        ),
      draft && draft.kind !== 'page' ? DRAFT_ID : activeThreadId,
    );
  }, [editor, threads, activeThreadId, draft]);

  // COL-07 볼 수 없게 됐다(권한 상실·휴지통): 내용을 내리고 다시 불러온다 → 404 화면
  useEffect(() => {
    if (state.forbidden) void qc.invalidateQueries({ queryKey: qk.page(page.id) });
  }, [state.forbidden, qc, page.id]);

  if (state.forbidden)
    return <NotFoundPage canRequestAccess pageId={page.id} localCopy={state.unmerged} />;

  const checkEmpty = (e: Editor) => setEmpty(e.isEmpty);
  const status = saveStatus(state);
  // 06 §4.1 본문 좌우 여백: 1024px 이상 최소 96px(핸들 거터 44px 포함), 미만 24px
  const width = isDb
    ? 'max-w-none'
    : page.fullWidth || embedded
      ? 'max-w-[calc(1280px+48px)] lg:max-w-[calc(1280px+192px)]'
      : 'max-w-[calc(var(--doc-width)+48px)] lg:max-w-[calc(var(--doc-width)+192px)]';
  const showMargin = wideMargin && !!editor && !page.fullWidth && !embedded && !isDb;

  return (
    <article
      ref={articleRef}
      aria-labelledby={titleId}
      data-font={page.font === 'default' ? undefined : page.font}
      data-size={page.smallText ? 'small' : undefined}
      className="pb-24"
    >
      {!embedded && <PageTopBar page={page} status={status} peers={state.peers} />}
      <CollabBanners
        pageId={page.id}
        state={state}
        editable={canEditPage(page)}
        onDismiss={dismiss}
        copyDoc={() => (editor && !editor.isDestroyed ? toMarkdown(editor.getJSON()).trim() : '')}
      />
      <PageCover page={page} editable={canEditPage(page)} />
      <div className={cn('flex justify-center', showMargin && 'gap-6')}>
        <div
          className={cn('min-w-0 flex-1', showMargin ? 'max-w-[calc(var(--doc-width)+192px)]' : '')}
        >
          <div
            className={cn(
              'group/head mx-auto w-full px-6 lg:px-24',
              width,
              page.cover ? 'pt-0' : embedded ? 'pt-8' : 'pt-16',
            )}
          >
            <PageIconView page={page} editable={canEditPage(page)} />
            <PageHeaderButtons page={page} editable={canEditPage(page)} />
            <CollabTitle
              doc={titleReady ? (handle?.doc ?? null) : null}
              fallback={page.title}
              editable={editable && titleReady}
              autoFocus={freshPage}
              id={titleId}
              onEnter={() => focusBodyStart(editorRef.current)}
            />
            <PageMeta
              page={page}
              readOnly={!editable}
              collabReadOnly={state.readOnly}
              tooLarge={state.tooLarge}
            />
            <PresenceText peers={state.peers} />
            {page.kind === 'row' && page.databaseId && (
              <RowProperties dbId={page.databaseId} rowId={page.id} />
            )}
            {!embedded && <PageComments page={page} />}
          </div>
          <div className={cn('mx-auto mt-4 w-full px-6 lg:px-24', width)}>
            {isDb && <DatabaseView databaseId={page.id} />}
            {!isDb &&
              services &&
              (ready && handle ? (
                <LibroEditor
                  key="collab"
                  services={services}
                  collab={{
                    document: handle.doc,
                    caret: {
                      provider: handle.provider,
                      user: {
                        id: me?.id,
                        name: me?.name ?? '',
                        color: `var(--collab-${collabColorIndex(me?.id ?? '')})`,
                      },
                    },
                  }}
                  editable={editable}
                  ariaLabel={t('page.bodyLabel', { title: page.title || t('page.untitled') })}
                  focusBlockId={focusBlockId}
                  onReady={(e) => {
                    editorRef.current = e;
                    setEditor(e);
                    checkEmpty(e);
                  }}
                  onUpdate={checkEmpty}
                />
              ) : (
                // 04 §8.2 첫 화면은 REST contentJson으로 즉시 그린다(읽기 전용) → 동기화되면 Yjs 편집기로
                <LibroEditor
                  key="static"
                  services={services}
                  content={page.contentJson}
                  editable={false}
                  ariaLabel={t('page.bodyLabel', { title: page.title || t('page.untitled') })}
                  focusBlockId={focusBlockId}
                />
              ))}
            {!isDb && ready && editable && empty && (
              <EmptyPageHints
                onWrite={() => focusBodyStart(editorRef.current)}
                onImport={() =>
                  useIoDialogs.getState().openImport({
                    kind: 'page',
                    pageId: page.id,
                    title: page.title,
                    mode: 'append',
                  })
                }
                {...(editable ? { onTemplate: () => nav(`/templates?for=${page.id}`) } : {})}
              />
            )}
            <Backlinks pageId={page.id} />
          </div>
        </div>
        {showMargin && (
          <div className={cn('shrink-0 pr-6', page.cover ? 'pt-6' : 'pt-16')}>
            <MarginThreads page={page} editor={editor} />
          </div>
        )}
      </div>
      {!embedded && <RowPeekHost />}
      {!embedded &&
        panel === 'comments' &&
        panelSlot &&
        createPortal(
          <CommentsPanel page={page} editor={editor} showDraft={!showMargin} />,
          panelSlot,
        )}
      {!embedded &&
        panel === 'versions' &&
        panelSlot &&
        createPortal(<VersionsPanel page={page} />, panelSlot)}
    </article>
  );
}

/** 요소 폭 (ResizeObserver) */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([e]) => e && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** 06 §5.8 빈 페이지: 템플릿으로 시작 · 빈 페이지로 계속 쓰기 · 가져오기 (UX-05) */
function EmptyPageHints({
  onWrite,
  onTemplate,
  onImport,
}: {
  onWrite: () => void;
  onTemplate?: () => void;
  onImport: () => void;
}) {
  const items = [
    { key: 'template', label: t('page.emptyTemplate'), disabled: !onTemplate, run: onTemplate },
    { key: 'write', label: t('page.emptyWrite'), disabled: false, run: onWrite },
    { key: 'import', label: t('page.emptyImport'), disabled: false, run: onImport },
  ];
  return (
    <ul aria-label={t('page.emptyLabel')} className="mt-2 flex flex-col">
      {items.map((i) => (
        <li key={i.key}>
          <button
            type="button"
            disabled={i.disabled}
            onClick={i.run}
            title={i.disabled ? t('common.comingSoon') : undefined}
            className="h-8 w-full rounded-sm px-2 text-left text-ui-body text-tertiary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60"
          >
            {i.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
