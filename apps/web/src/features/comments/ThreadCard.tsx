import { CommentEditor } from '@libro/editor/react';
import type { CommentDoc, CommentDto, PageDto, ThreadDto } from '@libro/shared';
import { Avatar, Button, Dialog, IconButton, Menu, Tooltip, useToast, cn } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, MoreHorizontal, RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  createComment,
  deleteComment,
  editComment,
  reopenThread,
  resolveThread,
  upsertComment,
  upsertThread,
} from '../../api/comments';
import { suggestMentions } from '../../api/mentions';
import { errorText, LANGUAGE, LOCALE, t } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useSession } from '../../stores/session';
import { CommentBody } from './CommentBody';
import { mentionCannotView } from '../pages/editorServices';

const when = (iso: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

export const can = (page: PageDto, a: string) => page.allowedActions.includes(a as never);

/** 작성창 (새 스레드·답글·편집 공용) */
export function Composer({
  page,
  initial,
  autoFocus,
  ariaLabel,
  onSubmit,
  onCancel,
}: {
  page: PageDto;
  initial?: CommentDoc | null;
  autoFocus?: boolean;
  ariaLabel: string;
  onSubmit: (doc: CommentDoc) => Promise<void>;
  onCancel?: () => void;
}) {
  const toast = useToast();
  return (
    // 포커스 링은 이 테두리 하나 (안쪽 편집기는 outline 없음, M2 검토 M6)
    <div className="rounded-sm border border-line-strong bg-canvas px-2 py-1.5 focus-within:outline-2 focus-within:outline-focus">
      <CommentEditor
        lang={LANGUAGE}
        ariaLabel={ariaLabel}
        initial={initial ?? null}
        autoFocus={autoFocus}
        suggest={(q, signal) => suggestMentions(q, page.id, signal)}
        notify={(m) => toast.show({ message: m })}
        onCannotView={(u) => mentionCannotView(toast, page.id, u, can(page, 'page.share'))}
        submitLabel={t('comment.submit')}
        // 실패하면 알리고 다시 던진다 → 편집기가 내용을 지우지 않는다 (M2 검토 H2)
        onSubmit={(doc) =>
          onSubmit(doc).catch((e: unknown) => {
            toast.show({ message: `${t('comment.sendFailed')} ${errorText(e)}`, tone: 'danger' });
            throw e;
          })
        }
        {...(onCancel ? { onCancel } : {})}
      />
      <p className="mt-1 text-ui-caption text-tertiary">{t('comment.hint')}</p>
    </div>
  );
}

/**
 * 06 §5.7 스레드 카드: 원문 인용 1줄(text.tertiary, 왼쪽 2px amber), 댓글 행(아바타 24 + 이름 600 + 시간),
 * 본문 14px, 아래 답글 입력, 오른쪽 위 해결 ✓
 */
export function ThreadCard({
  page,
  thread,
  active,
  detached,
  liveQuote,
  onFocus,
}: {
  page: PageDto;
  thread: ThreadDto;
  active?: boolean;
  /** 인라인 스레드의 원문이 지워졌다 */
  detached?: boolean;
  /** 위치를 풀 수 있으면 지금 문서의 그 범위 글자 (저장된 quote보다 우선, M2 보안 L-5) */
  liveQuote?: string | null;
  onFocus?: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useSession((s) => s.me);
  const [replying, setReplying] = useState(false);
  const replyBtn = useRef<HTMLButtonElement>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const fail = (e: unknown) => toast.show({ message: errorText(e), tone: 'danger' });
  const resolved = !!thread.resolvedAt;
  const quote =
    thread.kind === 'inline' && thread.anchor && 'quote' in thread.anchor
      ? liveQuote || thread.anchor.quote
      : null;
  // 답글 취소 → "답글 달기" 버튼으로 (H5)
  const cancelReply = () => {
    setReplying(false);
    requestAnimationFrame(() => replyBtn.current?.focus());
  };

  const toggleResolve = () =>
    (resolved ? reopenThread(thread.id) : resolveThread(thread.id))
      .then((r) => {
        upsertThread(qc, r.thread);
        toast.show({ message: resolved ? t('comment.reopened') : t('comment.resolvedToast') });
      })
      .catch(fail);

  return (
    <article
      aria-label={t('comment.thread', { name: thread.createdBy?.name ?? '' })}
      aria-current={active ? 'true' : undefined}
      data-thread-id={thread.id}
      tabIndex={-1}
      onFocus={onFocus}
      onClick={onFocus}
      className={cn(
        // 06 §5.7: 열린 카드는 왼쪽 3px border.comment-active + 그림자 (M7). 해결됨은 흐리게 하지 않고 표시로 (M2)
        'rounded-xl border border-line bg-canvas p-3 text-primary focus-visible:outline-2 focus-visible:outline-focus',
        active && 'border-l-[3px] border-l-[var(--border-comment-active)] shadow-menu',
      )}
    >
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {thread.kind === 'inline' &&
            (detached ? (
              <p className="border-l-2 border-line pl-2 text-ui-caption text-tertiary italic">
                {t('comment.detached')}
              </p>
            ) : (
              quote && (
                <p className="truncate border-l-2 border-[var(--border-comment-active)] pl-2 text-ui-caption text-tertiary">
                  {quote}
                </p>
              )
            ))}
          {thread.kind === 'block' && (
            <p className="text-ui-caption text-tertiary">{t('comment.onBlock')}</p>
          )}
          {thread.kind === 'page' && (
            <p className="text-ui-caption text-tertiary">{t('comment.onPage')}</p>
          )}
          {resolved && (
            <p className="mt-1 flex items-center gap-1 text-ui-caption text-status-verified">
              <CheckCircle2 aria-hidden size={14} />
              <span className="font-semibold">{t('comment.resolvedLabel')}</span>
              <span>· {t('comment.resolvedBy', { name: thread.resolvedBy?.name ?? '' })}</span>
            </p>
          )}
        </div>
        {can(page, 'comment.resolve') && (
          <Tooltip content={resolved ? t('comment.reopen') : t('comment.resolve')}>
            <IconButton
              size={24}
              label={resolved ? t('comment.reopen') : t('comment.resolve')}
              icon={resolved ? <RotateCcw size={14} /> : <Check size={14} />}
              onClick={(e) => {
                e.stopPropagation();
                void toggleResolve();
              }}
            />
          </Tooltip>
        )}
      </div>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {thread.comments.map((c) => (
          <li key={c.id}>
            <CommentRow
              page={page}
              comment={c}
              mine={c.author?.id === me?.id}
              editing={editing === c.id}
              onEdit={() => setEditing(c.id)}
              onDone={() => setEditing(null)}
              onDelete={() => setConfirmDel(c.id)}
            />
          </li>
        ))}
      </ol>
      {!resolved && can(page, 'comment.create') && (
        <div className="mt-3">
          {replying ? (
            <Composer
              page={page}
              autoFocus
              ariaLabel={t('comment.replyLabel')}
              onCancel={cancelReply}
              onSubmit={async (doc) => {
                const r = await createComment(page.id, { threadId: thread.id, body: doc });
                upsertComment(qc, r.comment, r.thread);
              }}
            />
          ) : (
            <button
              ref={replyBtn}
              type="button"
              onClick={() => setReplying(true)}
              className="h-8 w-full rounded-sm border border-line px-2 text-left text-ui-body-sm text-tertiary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
            >
              {t('comment.reply')}
            </button>
          )}
        </div>
      )}
      {/* L5 삭제 전 확인 */}
      <Dialog
        open={!!confirmDel}
        onOpenChange={(o) => !o && setConfirmDel(null)}
        title={t('comment.deleteConfirmTitle')}
        description={t('comment.deleteConfirm')}
        closeLabel={t('common.close')}
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmDel(null)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              onClick={() => {
                const id = confirmDel;
                setConfirmDel(null);
                if (id)
                  void deleteComment(id)
                    .then((r) => upsertComment(qc, r.comment))
                    .catch(fail);
              }}
            >
              {t('comment.delete')}
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </article>
  );
}

function CommentRow({
  page,
  comment,
  mine,
  editing,
  onEdit,
  onDone,
  onDelete,
}: {
  page: PageDto;
  comment: CommentDto;
  mine: boolean;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
  onDelete: () => void;
}) {
  const qc = useQueryClient();
  const deleted = !!comment.deletedAt || !comment.body;
  const canEdit = mine && can(page, 'comment.edit_own') && !deleted;
  const canDelete =
    !deleted && (mine ? can(page, 'comment.edit_own') : can(page, 'comment.delete_any'));
  return (
    <div className="flex gap-2">
      {comment.author ? (
        <Avatar
          userId={comment.author.id}
          name={comment.author.name}
          src={avatarSrc(comment.author.avatarUrl)}
          size={24}
        />
      ) : (
        <span aria-hidden className="size-6 shrink-0 rounded-full bg-subtle" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-ui-body font-semibold">
            {comment.author?.name ?? t('page.unknownUser')}
          </span>
          <time dateTime={comment.createdAt} className="shrink-0 text-ui-caption text-tertiary">
            {when(comment.createdAt)}
          </time>
          {comment.editedAt && !deleted && (
            <span className="text-ui-caption text-tertiary">{t('comment.edited')}</span>
          )}
          {(canEdit || canDelete) && (
            <span className="ml-auto">
              <Menu
                label={t('comment.menu')}
                align="end"
                items={[
                  ...(canEdit ? [{ key: 'edit', label: t('comment.edit'), onSelect: onEdit }] : []),
                  ...(canDelete
                    ? [
                        {
                          key: 'del',
                          label: t('comment.delete'),
                          tone: 'danger' as const,
                          onSelect: onDelete,
                        },
                      ]
                    : []),
                ]}
                trigger={
                  <IconButton
                    size={20}
                    label={t('comment.menu')}
                    icon={<MoreHorizontal size={14} />}
                  />
                }
              />
            </span>
          )}
        </div>
        {deleted ? (
          <p className="m-0 text-ui-body text-tertiary italic">{t('comment.deleted')}</p>
        ) : editing ? (
          <div className="mt-1">
            <Composer
              page={page}
              autoFocus
              initial={comment.body}
              ariaLabel={t('comment.editLabel')}
              onCancel={onDone}
              onSubmit={async (doc) => {
                const r = await editComment(comment.id, doc);
                upsertComment(qc, r.comment);
                onDone();
              }}
            />
          </div>
        ) : (
          comment.body && <CommentBody doc={comment.body} />
        )}
      </div>
    </div>
  );
}
