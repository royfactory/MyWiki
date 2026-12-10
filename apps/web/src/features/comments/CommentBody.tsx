import type { CommentDoc } from '@libro/shared';
import { isAllowedCommentHref } from '@libro/shared';
import { Fragment, type ReactNode } from 'react';
import { cn } from '@libro/ui';
import { Link } from 'react-router';
import { t } from '../../i18n';
import { useSession } from '../../stores/session';
import { usePageRefInfo } from '../pages/editorServices';

// 댓글 본문 렌더 (CommentDoc → React 요소). HTML 문자열을 만들지 않는다
export function CommentBody({ doc }: { doc: CommentDoc }) {
  const me = useSession((st) => st.me?.id);
  return (
    <div className="flex flex-col gap-1 text-ui-body text-primary [overflow-wrap:anywhere]">
      {doc.content.map((p, i) => (
        <p key={i} className="m-0 min-h-5">
          {(p.content ?? []).map((n, j) => {
            if (n.type === 'hardBreak') return <br key={j} />;
            if (n.type === 'mention')
              return n.attrs.kind === 'user' ? (
                // 이름은 서버가 지금 이름으로 다시 쓴 label (M2 보안 L-5). 나를 부른 칩은 bg.mention-me
                <span
                  key={j}
                  className={cn(
                    'rounded-xs px-1',
                    n.attrs.id === me ? 'bg-mention-me text-on-brand' : 'bg-mention text-link',
                  )}
                >
                  @{n.attrs.label ?? ''}
                </span>
              ) : (
                <PageMention key={j} id={n.attrs.id} />
              );
            let el: ReactNode = n.text;
            for (const m of n.marks ?? []) {
              if (m.type === 'bold') el = <strong>{el}</strong>;
              else if (m.type === 'italic') el = <em>{el}</em>;
              else if (m.type === 'code')
                el = <code className="rounded-xs bg-subtle px-1 font-mono text-[0.9em]">{el}</code>;
              else if (m.type === 'link' && isAllowedCommentHref(m.attrs.href))
                el = (
                  <a
                    href={m.attrs.href}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="text-link underline underline-offset-2"
                  >
                    {el}
                  </a>
                );
            }
            return <Fragment key={j}>{el}</Fragment>;
          })}
        </p>
      ))}
    </div>
  );
}

/**
 * 페이지 멘션: 저장된 label이 아니라 id로 지금 내 권한에 맞는 제목을 그린다 (M2 검토 H4, 보안 M-2).
 * 볼 수 없으면 "접근 권한 없는 페이지"(링크 아님), 휴지통이면 취소선
 */
function PageMention({ id }: { id: string }) {
  const info = usePageRefInfo(id);
  if (!info) return <span className="text-tertiary">…</span>;
  if (info.missing) return <span className="text-tertiary">{t('page.refInaccessible')}</span>;
  const title = info.title || t('page.untitled');
  return (
    <Link
      to={`/p/${id}`}
      title={info.trashed ? t('page.refTrashed') : undefined}
      className={cn(
        'text-page-link underline decoration-[var(--text-page-link-underline)] underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus',
        info.trashed && 'line-through',
      )}
    >
      {info.emoji ? `${info.emoji} ` : ''}
      {title}
      {info.trashed && <span className="sr-only"> ({t('page.refTrashed')})</span>}
    </Link>
  );
}
