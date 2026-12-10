import type { CellValue, DbPropertyDto, UserRef } from '@libro/shared';
import { Avatar, cn } from '@libro/ui';
import { Check } from 'lucide-react';
import { t } from '../../i18n';
import {
  asIds,
  formatDateValue,
  formatNumber,
  isEmptyValue,
  optionById,
  TAG_CLASS,
  type TagColor,
} from './format';

// 06 §5.6 속성 값 표시: 선택 태그(배경 + 글자, 모서리 4px, 높이 20px, 12px 500), 상태는 태그 앞 점 6px,
// 사람은 아바타 20px + 이름, 날짜 YYYY. M. D., 체크박스 16px, URL은 text.link

export function Tag({
  name,
  color,
  dot,
  className,
}: {
  name: string;
  color: TagColor;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 max-w-full min-w-0 shrink-0 items-center gap-1 rounded-xs px-1.5 text-ui-caption font-medium',
        TAG_CLASS[color],
        className,
      )}
    >
      {dot && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />}
      <span className="truncate">{name}</span>
    </span>
  );
}

export function PersonChip({ user, id }: { user: UserRef | undefined; id: string }) {
  const name = user?.name ?? t('db.unknownUser');
  return (
    <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5">
      <Avatar userId={id} name={name} src={user?.avatarUrl ?? null} size={20} />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function CheckMark({ checked }: { checked: boolean }) {
  return (
    <span
      role="img"
      aria-label={checked ? t('db.checked') : t('db.unchecked')}
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-xs border',
        checked
          ? 'border-action-primary bg-action-primary text-on-brand'
          : 'border-line-strong bg-canvas',
      )}
    >
      {checked && <Check size={12} strokeWidth={3} aria-hidden />}
    </span>
  );
}

/** 셀·카드·행 속성에 보이는 값 (편집 아님) */
export function CellView({
  prop,
  value,
  users,
  wrap,
  inGrid,
}: {
  prop: DbPropertyDto;
  value: CellValue;
  users: Record<string, UserRef>;
  wrap?: boolean;
  /** 표 셀 안: 링크는 탭 정지가 아니다(셀에서 Ctrl+Enter로 연다, H7) */
  inGrid?: boolean;
}) {
  if (prop.type === 'checkbox') return <CheckMark checked={value === true} />;
  if (isEmptyValue(value)) return null;
  switch (prop.type) {
    case 'number':
      return (
        <span className="tabular-nums">
          {typeof value === 'number' ? formatNumber(value, prop.config.format) : ''}
        </span>
      );
    case 'select':
    case 'status':
    case 'multi_select':
      return (
        <span
          className={cn('flex min-w-0 items-center gap-1', wrap ? 'flex-wrap' : 'overflow-hidden')}
        >
          {asIds(value).map((id) => {
            const o = optionById(prop, id);
            return o ? (
              <Tag key={id} name={o.name} color={o.color} dot={prop.type === 'status'} />
            ) : null;
          })}
        </span>
      );
    case 'person':
    case 'created_by':
    case 'updated_by':
      return (
        <span
          className={cn('flex min-w-0 items-center gap-2', wrap ? 'flex-wrap' : 'overflow-hidden')}
        >
          {asIds(value).map((id) => (
            <PersonChip key={id} id={id} user={users[id]} />
          ))}
        </span>
      );
    case 'date':
    case 'created_time':
    case 'updated_time':
      return <span className="block truncate">{formatDateValue(value)}</span>;
    case 'url':
      return typeof value === 'string' ? (
        <a
          href={value}
          target="_blank"
          rel="noopener noreferrer nofollow"
          onClick={(e) => e.stopPropagation()}
          {...(inGrid ? { tabIndex: -1 } : {})}
          className={cn(
            'text-link underline underline-offset-2',
            wrap ? 'break-all' : 'block truncate',
          )}
        >
          {value}
        </a>
      ) : null;
    default:
      return (
        <span className={cn(wrap ? 'break-words whitespace-pre-wrap' : 'block truncate')}>
          {String(value)}
        </span>
      );
  }
}
