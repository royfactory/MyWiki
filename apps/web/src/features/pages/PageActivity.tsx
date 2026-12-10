import type { PageActivityItem, PageActivityPlace, PageRole } from '@libro/shared';
import { Avatar, Button } from '@libro/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { usePageActivity } from '../../api/activity';
import { errorText, t, type MessageKey } from '../../i18n';
import { avatarSrc } from '../../lib/basePath';
import { fmtDateTime } from '../../lib/format';

// VRF-01 페이지 활동 기록 (페이지 정보 패널의 "활동" 절): 최신순, 행위자 아바타·이름, 종류별 문구, 사용자 시간대 시각, 더 보기

/** 파일 형식 이름은 번역하지 않는 고유 표기 */
const KIND_LABEL: Record<string, string> = {
  markdown: 'Markdown',
  docx: 'Word(DOCX)',
  confluence: 'Confluence',
  pdf: 'PDF',
  csv: 'CSV',
  html: 'HTML',
};
const kindLabel = (k: string | undefined) => (k ? (KIND_LABEL[k] ?? k.toUpperCase()) : '');
const roleLabel = (r: PageRole | undefined) => (r ? t(`role.${r}` as MessageKey) : '');

function placeText(p: PageActivityPlace | undefined): string {
  if (!p || p.hidden) return t('activity.placeHidden');
  if (!p.parentId) return t('activity.placeTop');
  return t('activity.placeTitle', { title: p.title || t('page.untitled') });
}

function subjectText(s: PageActivityItem['data']['subject']): string {
  if (!s) return t('activity.subjectUnknown');
  if (s.type === 'workspace') return t('activity.subjectWorkspace');
  return s.name ?? t('activity.subjectUnknown');
}

/** 종류별 문구 (ko·en, 07 §3 `activity.<종류>`) */
export function activityText(it: PageActivityItem): string {
  const d = it.data;
  switch (it.action) {
    case 'page.verified':
      return d.months ? t('activity.verifiedMonths', { count: d.months }) : t('activity.verified');
    case 'page.unverified':
      return t('activity.unverified');
    case 'page.locked':
      return t('activity.locked');
    case 'page.unlocked':
      return t('activity.unlocked');
    case 'page.moved': {
      const base = t('activity.moved', { from: placeText(d.from), to: placeText(d.to) });
      return d.acrossTeamspaces ? `${base} ${t('activity.movedAcross')}` : base;
    }
    case 'page.inherit_changed':
      return d.inherit
        ? t('activity.inheritOn')
        : d.copied
          ? t('activity.inheritOffCopied', { count: d.copied })
          : t('activity.inheritOff');
    case 'page.grant_added':
      return t('activity.grantAdded', { subject: subjectText(d.subject), role: roleLabel(d.role) });
    case 'page.grant_changed':
      return t('activity.grantChanged', {
        subject: subjectText(d.subject),
        from: roleLabel(d.fromRole),
        role: roleLabel(d.role),
      });
    case 'page.grant_removed':
      return t('activity.grantRemoved', {
        subject: subjectText(d.subject),
        role: roleLabel(d.role),
      });
    case 'page.version_restored':
      return t('activity.versionRestored');
    case 'page.trashed':
      return d.count && d.count > 1
        ? t('activity.trashedWith', { count: d.count })
        : t('activity.trashed');
    case 'page.restored':
      return t('activity.restored');
    case 'page.imported':
      return t(d.mode === 'replace' ? 'activity.importedReplace' : 'activity.imported', {
        kind: kindLabel(d.kind),
      });
    case 'page.exported':
      return t('activity.exported', { kind: kindLabel(d.kind) });
    case 'db.csv_imported':
      return t('activity.csvImported', { count: d.count ?? 0 });
    default:
      return t('activity.other');
  }
}

export function PageActivity({ pageId }: { pageId: string }) {
  const q = usePageActivity(pageId);
  const headingId = useId();
  const list = useRef<HTMLOListElement>(null);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const [focusAt, setFocusAt] = useState<number | null>(null);
  // "더 보기"가 사라질 수 있으니 새로 붙은 첫 행으로 포커스 (06 §5.1 사라지는 요소의 포커스). 그려진 뒤에
  useEffect(() => {
    if (focusAt === null || items.length <= focusAt) return;
    list.current?.querySelectorAll<HTMLElement>('li[data-activity]')[focusAt]?.focus();
    setFocusAt(null);
  }, [focusAt, items.length]);
  const more = async () => {
    const before = items.length;
    const r = await q.fetchNextPage();
    if (!r.isError) setFocusAt(before);
  };
  return (
    <section aria-labelledby={headingId} className="border-t border-line px-4 py-3">
      <h3 id={headingId} className="m-0 mb-2 text-ui-title-sm font-semibold text-primary">
        {t('activity.title')}
      </h3>
      {q.isPending ? (
        <p className="m-0 text-ui-body text-tertiary">{t('app.loading')}</p>
      ) : q.isError ? (
        <p role="alert" className="m-0 text-ui-body text-danger">
          {errorText(q.error)}
        </p>
      ) : items.length === 0 ? (
        <p className="m-0 text-ui-body text-tertiary">{t('activity.empty')}</p>
      ) : (
        <ol ref={list} className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((it) => (
            <li
              key={it.id}
              data-activity=""
              tabIndex={-1}
              className="flex gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="mt-0.5 shrink-0">
                {it.actor ? (
                  <Avatar
                    userId={it.actor.id}
                    name={it.actor.name}
                    src={avatarSrc(it.actor.avatarUrl)}
                    size={20}
                  />
                ) : (
                  <span aria-hidden className="inline-block size-5 rounded-full bg-muted" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-ui-body font-semibold text-primary">
                    {it.actor?.name ?? t('page.unknownUser')}
                  </span>
                  <time dateTime={it.createdAt} className="text-ui-caption text-tertiary">
                    {fmtDateTime(it.createdAt)}
                  </time>
                </span>
                <span className="block text-ui-body text-secondary">{activityText(it)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {q.hasNextPage && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          disabled={q.isFetchingNextPage}
          aria-busy={q.isFetchingNextPage || undefined}
          onClick={() => void more()}
        >
          {q.isFetchingNextPage ? t('app.loading') : t('activity.more')}
        </Button>
      )}
      {q.isFetchNextPageError && (
        <p role="alert" className="m-0 mt-1 text-ui-caption text-danger">
          {errorText(q.error)}
        </p>
      )}
    </section>
  );
}
