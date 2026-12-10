import type { NotificationDto, PageRole } from '@libro/shared';
import { Avatar, Button, Select, Skeleton, cn, useToast } from '@libro/ui';
import { useRef, useState } from 'react';
import { approveAccess, denyAccess } from '../../api/access';
import { useBootstrap } from '../../api/queries';
import { unverifyPage, verifyPage } from '../../api/verification';
import { ApiError } from '../../api/client';
import { useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { useNavigate } from 'react-router';
import { markRead, useNotifications } from '../../api/notifications';
import { errorText, LANGUAGE, t, type MessageKey } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { useCommentsUi } from '../comments/store';
import { roleOptions } from '../sharing/ShareDialog';
import { fmtDate } from '../../lib/format';
import { pageTitleText } from '../../lib/pageTitle';

// NOTI-01 알림 문구는 웹이 type + data + actors로 만든다 (ko/en)

/** "김세아" · "김세아, 박민수" · "김세아 외 3명" */
export function actorsText(n: Pick<NotificationDto, 'actors' | 'actorCount'>): string {
  const names = n.actors.map((a) => a.name);
  if (!names.length) return t('noti.someone');
  if (n.actorCount <= 1) return names[0]!;
  if (n.actorCount === 2 && names.length >= 2) return t('noti.two', { a: names[0]!, b: names[1]! });
  return t('noti.many', { a: names[0]!, count: n.actorCount - 1 });
}

export function notificationText(n: NotificationDto): string {
  const who = actorsText(n);
  const key: MessageKey =
    n.type === 'comment_on_followed'
      ? n.data.event === 'resolved'
        ? 'noti.type.comment_resolved'
        : 'noti.type.comment_on_followed'
      : n.type === 'job_done'
        ? jobKey(n)
        : n.type === 'access_decided'
          ? n.data.decision === 'denied'
            ? 'noti.type.access_denied'
            : 'noti.type.access_approved'
          : (`noti.type.${n.type}` as MessageKey);
  // 볼 수 없게 된 알림은 서버가 data를 비운다 → 역할이 없으면 괄호 없는 문구 (빈 "()" 방지)
  if ((key === 'noti.type.shared' || key === 'noti.type.access_approved') && !n.data.role)
    return t(`${key}NoRole` as MessageKey, { who });
  return t(key, { who, role: n.data.role ? t(`role.${n.data.role}` as MessageKey) : '' });
}

/** IO-06 job_done: 가져오기·내보내기 × 성공·실패 */
const jobKey = (n: NotificationDto): MessageKey =>
  `noti.type.job_done.${n.data.jobKind ?? 'import'}.${n.data.jobStatus ?? 'done'}` as MessageKey;

const ago = (iso: string) => {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(LANGUAGE, { numeric: 'auto' });
  if (diff < 60) return rtf.format(0, 'second');
  if (diff < 3600) return rtf.format(-Math.floor(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.floor(diff / 3600), 'hour');
  if (diff < 86400 * 7) return rtf.format(-Math.floor(diff / 86400), 'day');
  return fmtDate(iso);
};

/** 06 §5.7 알림 행 64px, 안 읽음은 왼쪽 6px 점 + 제목 600. 누르면 읽음 + 그 자리로 이동 */
export function NotificationRow({
  n,
  onNavigate,
}: {
  n: NotificationDto;
  onNavigate?: () => void;
}) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const comments = useCommentsUi();
  const toast = useToast();
  const unread = !n.readAt;
  const actor = n.actors[0];
  const blocked = !n.accessible || n.pageState === 'inaccessible';
  const pageText = blocked
    ? t('noti.inaccessible')
    : n.page
      ? pageTitleText(n.page)
      : t('page.untitled');
  const open = () => {
    if (unread)
      void markRead(qc, { ids: [n.id] }).catch(() =>
        toast.show({ message: t('noti.readFailed'), tone: 'danger' }),
      );
    // IO-06 작업 알림: 가져오기 성공은 가져온 페이지로, 나머지(내보내기 다운로드·실패)는 내 작업의 그 행으로
    if (n.type === 'job_done') {
      // DB-08 큰 CSV 가져오기(csv_import)는 내 작업 목록에 없다 → 성공·실패 모두 그 DB로 (DB가 없으면 이동하지 않음)
      if (n.data.jobKind === 'csv_import') {
        if (n.pageId && !blocked) nav(`/p/${n.pageId}`);
      } else if (n.data.jobKind === 'import' && n.data.jobStatus === 'done' && n.pageId && !blocked)
        nav(`/p/${n.pageId}`);
      else nav(`/jobs${n.data.jobId ? `?job=${n.data.jobId}` : ''}`);
      onNavigate?.();
      return;
    }
    // M9 볼 수 없는 페이지: 이동하지 않고 이유를 알린다
    if (blocked) {
      toast.show({ message: t('noti.inaccessibleHint') });
      return;
    }
    if (!n.pageId) return;
    if (n.threadId) comments.open(n.pageId, n.threadId);
    nav(
      `/p/${n.pageId}${n.data.blockId ? `#b-${n.data.blockId}` : ''}${n.threadId ? `?thread=${n.threadId}` : ''}`,
    );
    onNavigate?.();
  };
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={open}
        aria-disabled={blocked || undefined}
        // 스크린리더 이름은 쉼표로 끊어 읽는다 (M9)
        aria-label={[
          unread ? t('noti.unread') : '',
          notificationText(n),
          pageText,
          !blocked ? (n.data.snippet ?? '') : '',
          ago(n.updatedAt),
        ]
          .filter(Boolean)
          .join(', ')}
        className="relative flex min-h-16 w-full items-start gap-3 rounded-sm px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
      >
        <span
          aria-hidden
          className={cn(
            'mt-2 size-1.5 shrink-0 rounded-full',
            unread ? 'bg-action-primary' : 'bg-transparent',
          )}
        />
        {actor ? (
          <Avatar userId={actor.id} name={actor.name} src={avatarSrc(actor.avatarUrl)} size={32} />
        ) : (
          <span aria-hidden className="size-8 shrink-0 rounded-full bg-subtle" />
        )}
        <span className="min-w-0 flex-1">
          <span className={cn('block text-ui-body text-primary', unread && 'font-semibold')}>
            {notificationText(n)}
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-ui-caption text-secondary">
            <FileText aria-hidden size={12} className="shrink-0" />
            <span className={cn('truncate', n.pageState === 'trashed' && 'line-through')}>
              {pageText}
            </span>
          </span>
          {blocked && (
            <span className="mt-0.5 block text-ui-caption text-tertiary">
              {t('noti.inaccessibleHint')}
            </span>
          )}
          {!blocked && n.data.snippet && (
            <span className="mt-0.5 line-clamp-2 block text-ui-caption text-tertiary">
              {n.data.snippet}
            </span>
          )}
          <time dateTime={n.updatedAt} className="mt-0.5 block text-ui-caption text-tertiary">
            {ago(n.updatedAt)}
          </time>
        </span>
      </button>
      {n.type === 'access_request' && n.data.requestId && !blocked && (
        <AccessRequestActions
          requestId={n.data.requestId}
          who={actorsText(n)}
          page={n.page?.title || t('page.untitled')}
        />
      )}
      {(n.type === 'review_due' || n.type === 'review_expired') && n.pageId && !blocked && (
        <ReviewActions pageId={n.pageId} page={n.page?.title || t('page.untitled')} />
      )}
    </div>
  );
}

export function NotificationList({
  onNavigate,
  compact,
}: {
  onNavigate?: () => void;
  compact?: boolean;
}) {
  const q = useNotifications();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="text-ui-body font-semibold text-primary">{t('shell.inbox')}</h2>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            nav('/jobs');
            onNavigate?.();
          }}
        >
          {t('io.jobs.title')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!items.some((n) => !n.readAt)}
          onClick={() =>
            void markRead(qc, { all: true }).catch(() =>
              toast.show({ message: t('noti.readFailed'), tone: 'danger' }),
            )
          }
        >
          {t('noti.readAll')}
        </Button>
      </div>
      {q.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-2 px-3 py-2">
          <Skeleton height={48} />
          <Skeleton height={48} />
        </div>
      ) : q.isError ? (
        <p role="alert" className="px-3 py-4 text-ui-body text-danger">
          {errorText(q.error)}
        </p>
      ) : items.length ? (
        <ul
          className={cn(
            'm-0 flex list-none flex-col p-1',
            compact && 'max-h-[480px] overflow-y-auto',
          )}
        >
          {items.map((n) => (
            <li key={n.id}>
              <NotificationRow n={n} {...(onNavigate ? { onNavigate } : {})} />
            </li>
          ))}
          {q.hasNextPage && (
            <li className="p-2">
              <Button
                size="sm"
                variant="ghost"
                block
                onClick={() => void q.fetchNextPage()}
                loading={q.isFetchingNextPage}
              >
                {t('tree.loadMore')}
              </Button>
            </li>
          )}
        </ul>
      ) : (
        <p className="px-3 py-6 text-center text-ui-body text-tertiary">{t('noti.empty')}</p>
      )}
    </div>
  );
}

/** PERM-05 알림에서 바로 승인(역할 선택)·거절. 이미 처리된 요청이면 그렇다고 알린다 */
function AccessRequestActions({
  requestId,
  who,
  page,
}: {
  requestId: string;
  who: string;
  page: string;
}) {
  const toast = useToast();
  // M3 검토 H5·M6: 처리하면 버튼이 사라진다 → 미리 둔 상태 문장으로 포커스
  const statusRef = useRef<HTMLParagraphElement>(null);
  const focusStatus = () => requestAnimationFrame(() => statusRef.current?.focus());
  const [role, setRole] = useState<PageRole>('view');
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (p: Promise<unknown>, msg: string) => {
    setBusy(true);
    p.then(() => {
      setDone(msg);
      focusStatus();
    })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'ACCESS_REQUEST_DECIDED') {
          setDone(t('access.decided'));
          focusStatus();
        } else toast.show({ message: errorText(e), tone: 'danger' });
      })
      .finally(() => setBusy(false));
  };
  const status = (
    <p
      ref={statusRef}
      role="status"
      tabIndex={-1}
      className={
        done ? 'm-0 px-3 pb-2 pl-15 text-ui-caption text-secondary outline-none' : 'sr-only'
      }
    >
      {done ?? ''}
    </p>
  );
  if (done) return status;
  return (
    <>
      {status}
      <div className="flex items-center gap-2 px-3 pb-2 pl-15">
        <Select
          label={t('access.approveRoleOf', { name: who })}
          hideLabel
          value={role}
          onChange={(e) => setRole(e.target.value as PageRole)}
          // 요청은 전체 권한이 있는 사람에게 온다 → 공유 대화상자와 같은 순서·규칙
          options={roleOptions('full')}
          className="w-28"
        />
        <Button
          size="sm"
          variant="primary"
          aria-label={t('access.approveOf', { name: who, page, role: t(`role.${role}`) })}
          disabled={busy}
          onClick={() => run(approveAccess(requestId, role), t(`access.approvedRole.${role}`))}
        >
          {t('access.approve')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-label={t('access.denyOf', { name: who, page })}
          onClick={() => run(denyAccess(requestId), t('access.denied'))}
        >
          {t('access.deny')}
        </Button>
      </div>
    </>
  );
}

/** VRF-02 검토 알림에서 바로 "다시 검증"(워크스페이스 기본 기간)·"검증 해제" (M3 검토 L8). 권한이 없으면 서버가 403 */
function ReviewActions({ pageId, page }: { pageId: string; page: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const months = useBootstrap().data?.workspace.settings.reviewMonths ?? 6;
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const run = (p: Promise<unknown>, msg: string) => {
    setBusy(true);
    p.then(() => {
      setDone(msg);
      requestAnimationFrame(() => statusRef.current?.focus());
    })
      .catch((e: unknown) => toast.show({ message: errorText(e), tone: 'danger' }))
      .finally(() => setBusy(false));
  };
  const period = ([1, 3, 6, 12] as const).find((m) => m === months) ?? 6;
  return (
    <>
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={
          done ? 'm-0 px-3 pb-2 pl-15 text-ui-caption text-secondary outline-none' : 'sr-only'
        }
      >
        {done ?? ''}
      </p>
      {!done && (
        <div className="flex items-center gap-2 px-3 pb-2 pl-15">
          <Button
            size="sm"
            disabled={busy}
            aria-label={t('verify.reverifyOf', { page })}
            onClick={() =>
              run(verifyPage(qc, pageId, { expiresInMonths: period }), t('verify.done'))
            }
          >
            {t('verify.reverify')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={t('verify.unmarkOf', { page })}
            onClick={() => run(unverifyPage(qc, pageId), t('verify.removed'))}
          >
            {t('verify.unmark')}
          </Button>
        </div>
      )}
    </>
  );
}
