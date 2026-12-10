import { resolveAnchor, type Editor, type InlineAnchorValue } from '@libro/editor/react';
import type { PageDto, ThreadDto } from '@libro/shared';
import { Button, Switch } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createComment, upsertComment, useThreads } from '../../api/comments';
import { t } from '../../i18n';
import { useCommentsUi, type DraftTarget } from './store';
import { can, Composer, ThreadCard } from './ThreadCard';

// CMT-01~03 댓글 화면: 오른쪽 여백 카드(본문 영역 1240px 이상) · 우측 패널(그 미만) · 제목 아래 페이지 댓글

export const isDetached = (editor: Editor | null, t: ThreadDto) =>
  t.kind === 'inline' &&
  !!editor &&
  !!t.anchor &&
  'start' in t.anchor &&
  !resolveAnchor(editor.state, t.anchor as InlineAnchorValue);

/** 인라인 스레드 원문: 위치를 풀 수 있으면 지금 문서의 글자 (M2 보안 L-5) */
export function liveQuote(editor: Editor | null, th: ThreadDto): string | null {
  if (
    !editor ||
    editor.isDestroyed ||
    th.kind !== 'inline' ||
    !th.anchor ||
    !('start' in th.anchor)
  )
    return null;
  const r = resolveAnchor(editor.state, th.anchor as InlineAnchorValue);
  return r ? editor.state.doc.textBetween(r.from, r.to, ' ').slice(0, 500) : null;
}

/**
 * 편집기 문서가 바뀌면(원격 변경 포함) key()를 다시 계산해, 값이 달라졌을 때만 다시 그리게 하는 수 (QA4 P1).
 * 문서가 바뀔 때마다 다시 그리면 댓글 작성 중(초안 카드)에도 패널 전체를 다시 그려 편집기 쪽 타이밍이 흔들렸다
 */
export function useEditorDerived(editor: Editor | null, key: () => string): number {
  const [tick, setTick] = useState(0);
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    if (!editor) return;
    let last = keyRef.current();
    let frame = 0;
    const check = () => {
      if (frame) return;
      // 편집기 트랜잭션 도중에 React를 동기로 다시 그리지 않게 다음 프레임에
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (editor.isDestroyed) return;
        const next = keyRef.current();
        if (next === last) return;
        last = next;
        setTick((n) => n + 1);
      });
    };
    editor.on('update', check);
    return () => {
      cancelAnimationFrame(frame);
      editor.off('update', check);
    };
  }, [editor]);
  return tick;
}

/** 새 카드로 포커스 (보낸 뒤, H5) */
export function focusThread(id: string) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const els = [...document.querySelectorAll<HTMLElement>(`article[data-thread-id="${id}"]`)];
      (els.find((el) => el.offsetParent !== null) ?? els[0])?.focus();
    }),
  );
}

/** 새 스레드 작성 카드 */
export function DraftCard({
  page,
  draft,
  editor,
}: {
  page: PageDto;
  draft: DraftTarget;
  editor?: Editor | null;
}) {
  const qc = useQueryClient();
  const ui = useCommentsUi();
  // 취소 → 원래 편집기 선택으로 돌아간다 (H5)
  const cancel = () => {
    ui.clearDraft();
    if (!editor || editor.isDestroyed || draft.kind === 'page') return;
    if (draft.kind === 'inline') {
      const r = resolveAnchor(editor.state, draft.anchor);
      if (r) {
        editor.chain().focus().setTextSelection({ from: r.from, to: r.to }).run();
        return;
      }
    }
    editor.commands.focus();
  };
  return (
    <div className="rounded-xl border border-l-[3px] border-line border-l-[var(--border-comment-active)] bg-canvas p-3 shadow-menu">
      {draft.kind === 'inline' && (
        <p className="mb-2 truncate border-l-2 border-[var(--border-comment-active)] pl-2 text-ui-caption text-tertiary">
          {draft.anchor.quote}
        </p>
      )}
      <Composer
        page={page}
        autoFocus
        ariaLabel={t('comment.newLabel')}
        onCancel={cancel}
        onSubmit={async (body) => {
          const r = await createComment(
            page.id,
            draft.kind === 'inline'
              ? { kind: 'inline', anchor: draft.anchor, body }
              : draft.kind === 'block'
                ? { kind: 'block', blockId: draft.blockId, body }
                : { kind: 'page', body },
          );
          upsertComment(qc, r.comment, r.thread);
          ui.clearDraft();
          ui.open(page.id, r.thread.id);
          focusThread(r.thread.id);
        }}
      />
    </div>
  );
}

const byDoc = (editor: Editor | null) => (a: ThreadDto, b: ThreadDto) =>
  posOf(editor, a) - posOf(editor, b);
function posOf(editor: Editor | null, th: ThreadDto): number {
  if (!editor || !th.anchor) return Number.MAX_SAFE_INTEGER;
  if ('start' in th.anchor)
    return (
      resolveAnchor(editor.state, th.anchor as InlineAnchorValue)?.from ??
      Number.MAX_SAFE_INTEGER - 1
    );
  let hit = Number.MAX_SAFE_INTEGER - 1;
  const id = th.anchor.blockId;
  editor.state.doc.descendants((n, p) => {
    if (n.attrs.blockId === id) {
      hit = p;
      return false;
    }
    return hit === Number.MAX_SAFE_INTEGER - 1;
  });
  return hit;
}

/** 우측 패널 '댓글' (본문 영역 1240px 미만 또는 패널을 열었을 때): 모든 스레드, 해결된 댓글 보기 */
export function CommentsPanel({
  page,
  editor,
  showDraft,
}: {
  page: PageDto;
  editor: Editor | null;
  showDraft: boolean;
}) {
  const q = useThreads(page.id);
  const ui = useCommentsUi();
  // 다른 사람이 원문을 지우면 인용·"원문이 삭제됨"·순서를 다시 계산한다 (여백 카드와 같다)
  const version = useEditorDerived(editor, () =>
    (q.data ?? [])
      .filter((x) => x.kind === 'inline')
      .map(
        (x) =>
          `${x.id}:${isDetached(editor, x) ? 1 : 0}:${liveQuote(editor, x) ?? ''}:${posOf(editor, x)}`,
      )
      .join('|'),
  );
  const threads = useMemo(
    () => [...(q.data ?? [])].filter((x) => ui.showResolved || !x.resolvedAt).sort(byDoc(editor)),
    [q.data, ui.showResolved, editor, version],
  );
  useEffect(() => {
    if (!ui.activeThreadId) return;
    document
      .querySelector(`aside [data-thread-id="${ui.activeThreadId}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [ui.activeThreadId]);
  return (
    <div className="flex flex-col gap-3 p-4">
      <Switch
        checked={ui.showResolved}
        onCheckedChange={ui.setShowResolved}
        label={t('comment.showResolved')}
      />
      {showDraft && ui.draft && ui.draft.kind !== 'page' && ui.pageId === page.id && (
        <DraftCard page={page} draft={ui.draft} editor={editor} />
      )}
      {can(page, 'comment.create') && !ui.draft && (
        <Button size="sm" onClick={() => ui.startDraft(page.id, { kind: 'page' })}>
          <MessageSquare aria-hidden size={14} />
          {t('comment.addPage')}
        </Button>
      )}
      {q.isPending && <p className="text-ui-body text-tertiary">{t('app.loading')}</p>}
      {!q.isPending && !threads.length && (
        <p className="text-ui-body text-tertiary">{t('comment.empty')}</p>
      )}
      {threads.map((th) => (
        <ThreadCard
          key={th.id}
          page={page}
          thread={th}
          active={ui.activeThreadId === th.id}
          detached={isDetached(editor, th)}
          liveQuote={liveQuote(editor, th)}
          onFocus={() => ui.open(page.id, th.id)}
        />
      ))}
    </div>
  );
}

/**
 * 06 §4.1 인라인 댓글 여백: 본문 영역 1240px 이상에서 본문 오른쪽 280px에 스레드 카드. 카드는 원문 높이에 맞추고 겹치면 아래로 민다
 */
export function MarginThreads({ page, editor }: { page: PageDto; editor: Editor | null }) {
  const q = useThreads(page.id);
  const ui = useCommentsUi();
  const box = useRef<HTMLDivElement>(null);
  const [tops, setTops] = useState<Record<string, number>>({});
  const [tick, setTick] = useState(0);
  const threads = useMemo(
    () => (q.data ?? []).filter((x) => x.kind !== 'page' && !x.resolvedAt).sort(byDoc(editor)),
    [q.data, editor, tick],
  );
  useEffect(() => {
    if (!editor) return;
    const bump = () => setTick((n) => n + 1);
    editor.on('update', bump);
    window.addEventListener('resize', bump);
    return () => {
      editor.off('update', bump);
      window.removeEventListener('resize', bump);
    };
  }, [editor]);
  useLayoutEffect(() => {
    if (!editor || !box.current || editor.isDestroyed) return;
    const base = box.current.getBoundingClientRect().top;
    const next: Record<string, number> = {};
    let floor = 0;
    const items: { id: string; key: string }[] = [
      ...(ui.draft && ui.draft.kind !== 'page' ? [{ id: '__draft', key: '__draft' }] : []),
      ...threads.map((x) => ({ id: x.id, key: x.id })),
    ];
    const posFor = (id: string) => {
      if (id === '__draft' && ui.draft && ui.draft.kind !== 'page') {
        if (ui.draft.kind === 'inline')
          return resolveAnchor(editor.state, ui.draft.anchor)?.from ?? null;
        return null;
      }
      const th = threads.find((x) => x.id === id);
      const p = th ? posOf(editor, th) : null;
      return p !== null && p < Number.MAX_SAFE_INTEGER - 1 ? p : null;
    };
    for (const it of items) {
      const p = posFor(it.id);
      let top = floor;
      try {
        if (p !== null) top = Math.max(floor, editor.view.coordsAtPos(p).top - base);
      } catch {
        // 위치를 못 찾으면 아래로 쌓는다
      }
      next[it.key] = top;
      const el = box.current.querySelector<HTMLElement>(`[data-margin-key="${it.key}"]`);
      floor = top + (el?.offsetHeight ?? 120) + 8;
    }
    setTops((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  });
  return (
    <div
      ref={box}
      aria-label={t('comment.marginLabel')}
      role="region"
      data-margin-threads
      className="relative w-[280px]"
    >
      {ui.draft && ui.draft.kind !== 'page' && ui.pageId === page.id && (
        <div
          data-margin-key="__draft"
          className="absolute inset-x-0"
          style={{ top: tops.__draft ?? 0 }}
        >
          <DraftCard page={page} draft={ui.draft} editor={editor} />
        </div>
      )}
      {threads.map((th) => (
        <div
          key={th.id}
          data-margin-key={th.id}
          className="absolute inset-x-0"
          style={{ top: tops[th.id] ?? 0 }}
        >
          <ThreadCard
            page={page}
            thread={th}
            active={ui.activeThreadId === th.id}
            detached={isDetached(editor, th)}
            liveQuote={liveQuote(editor, th)}
            onFocus={() => ui.open(page.id, th.id)}
          />
        </div>
      ))}
    </div>
  );
}

/** CMT-02 페이지 댓글: 제목 아래 (페이지 전체에 대한 댓글) */
export function PageComments({ page }: { page: PageDto }) {
  const q = useThreads(page.id);
  const ui = useCommentsUi();
  const threads = (q.data ?? []).filter(
    (x) => x.kind === 'page' && (ui.showResolved || !x.resolvedAt),
  );
  const drafting = ui.draft?.kind === 'page' && ui.pageId === page.id;
  if (!threads.length && !drafting) return null;
  return (
    <section aria-label={t('comment.pageSection')} className="mt-4 flex flex-col gap-2">
      {threads.map((th) => (
        <ThreadCard
          key={th.id}
          page={page}
          thread={th}
          active={ui.activeThreadId === th.id}
          onFocus={() => ui.open(page.id, th.id)}
        />
      ))}
      {drafting && ui.draft && <DraftCard page={page} draft={ui.draft} />}
    </section>
  );
}
