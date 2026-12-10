import { Button, Dialog } from '@libro/ui';
import { useRef, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { errorText, LOCALE, t } from '../../i18n';
import { useMediaQuery } from '../../lib/useMediaQuery';

/** UX-01 767px 이하: 표 대신 카드 목록 */
export const NARROW_QUERY = '(max-width: 767px)';
export const useNarrow = () => useMediaQuery(NARROW_QUERY);

const dtf = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
const df = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' });
export const fmtDateTime = (iso: string | null) => (iso ? dtf.format(new Date(iso)) : '—');
export const fmtDate = (iso: string | null) => (iso ? df.format(new Date(iso)) : '—');

/** 관리 화면 오류 문구 (ADM 전용 코드는 error.<코드> i18n) */
export const adminError = (e: unknown) => errorText(e);
export const isForbidden = (e: unknown) => e instanceof ApiError && e.status === 403;

/**
 * 확인창: 처음 포커스는 "취소"(되돌릴 수 없는 동작을 Enter 한 번에 하지 않게), 닫히면 연 버튼으로 복귀(Dialog)
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger,
  busy,
  disabled,
  onConfirm,
  onClose,
  children,
  focusCancel = true,
}: {
  /** false면 내용 안 첫 입력(검색창 등)에 포커스 */
  focusCancel?: boolean;
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      {...(description ? { description } : {})}
      closeLabel={t('common.close')}
      size="md"
      {...(focusCancel
        ? {
            onOpenAutoFocus: (e: Event) => {
              e.preventDefault();
              cancelRef.current?.focus();
            },
          }
        : {})}
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            loading={!!busy}
            disabled={disabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

/** "더 보기" (커서) + 불러오는 중 */
export function MoreButton({
  hasNext,
  loading,
  onMore,
}: {
  hasNext: boolean;
  loading: boolean;
  onMore: () => void;
}) {
  if (!hasNext) return null;
  return (
    <div className="flex justify-center py-3">
      <Button variant="secondary" loading={loading} onClick={onMore}>
        {t('admin.more')}
      </Button>
    </div>
  );
}

/** 표 공통 클래스 (06 §5.3 단순 표: 격자 border.default, 머리글 bg.subtle 600) */
export const th =
  'border-b border-line bg-subtle px-3 py-2 text-left text-ui-body-sm font-semibold text-secondary whitespace-nowrap';
export const td = 'border-b border-line px-3 py-2 align-middle text-ui-body text-primary';

export function Badge({
  children,
  tone = 'default',
}: {
  children: ReactNode;
  tone?: 'default' | 'brand' | 'muted';
}) {
  const cls =
    tone === 'brand'
      ? 'bg-mention text-link'
      : tone === 'muted'
        ? 'bg-muted text-secondary'
        : 'bg-subtle text-primary';
  return (
    <span
      className={`inline-flex h-5 items-center rounded-xs px-1.5 text-ui-caption font-semibold ${cls}`}
    >
      {children}
    </span>
  );
}
