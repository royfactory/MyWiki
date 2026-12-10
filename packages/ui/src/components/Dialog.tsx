import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { cn } from '../cn.js';
import { IconButton } from './IconButton.js';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** 닫기 버튼 라벨 (i18n) */
  closeLabel: string;
  /** sm 400 / md 480(공유 대화상자 06 §5.5) / lg 640 / xl 960(버전 비교) */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** 본문 (확인창처럼 없으면 본문 영역을 그리지 않는다) */
  children?: ReactNode;
  footer?: ReactNode;
  /** 열릴 때 포커스를 줄 곳을 바꾸려면 e.preventDefault() 후 직접 옮긴다 */
  onOpenAutoFocus?: (e: Event) => void;
  /** 닫힐 때 포커스 복귀 위치를 바꾸려면 e.preventDefault() 후 직접 옮긴다 (기본: 연 버튼) */
  onCloseAutoFocus?: (e: Event) => void;
}

const WIDTH = {
  sm: 'max-w-[400px]',
  md: 'max-w-[480px]',
  lg: 'max-w-[640px]',
  xl: 'max-w-[960px]',
} as const;

/** 06 §5.1 Dialog: 모서리 16px, shadow.modal. 포커스 가두기·Esc 닫기·포커스 복귀는 Radix */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  size = 'sm',
  children,
  footer,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: DialogProps) {
  // 트리거 없이(상태로) 열어도 닫힐 때 연 요소로 포커스를 돌려준다 (Radix 기본은 Dialog.Trigger로만 돌려준다)
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && typeof document !== 'undefined')
      returnTo.current = document.activeElement as HTMLElement | null;
  }, [open]);
  const hasBody = children !== undefined && children !== null && children !== false;
  const closeAutoFocus =
    onCloseAutoFocus ??
    ((e: Event) => {
      const el = returnTo.current;
      if (el && el.isConnected) {
        e.preventDefault();
        el.focus();
      }
    });
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <D.Content
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl bg-canvas text-primary shadow-modal focus:outline-none',
            WIDTH[size],
          )}
          {...(description ? {} : { 'aria-describedby': undefined })}
          {...(onOpenAutoFocus ? { onOpenAutoFocus } : {})}
          onCloseAutoFocus={closeAutoFocus}
        >
          <div className="min-w-0 py-5 pr-14 pl-6">
            <D.Title className="text-ui-title-lg font-semibold">{title}</D.Title>
            {description && (
              <D.Description className="mt-1 text-ui-body text-secondary">
                {description}
              </D.Description>
            )}
          </div>
          {hasBody && <div className="-mt-2 overflow-y-auto px-6 pb-5">{children}</div>}
          {footer && (
            <div className="flex justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>
          )}
          {/* 06 §5.1 닫기 X는 DOM 맨 뒤(보이는 자리는 오른쪽 위): 첫 포커스가 X가 아니라 첫 입력·기본 동작에 간다 (M3 검토 H4) */}
          <D.Close asChild>
            <IconButton
              label={closeLabel}
              icon={<X size={18} strokeWidth={1.75} />}
              className="absolute top-4 right-4"
            />
          </D.Close>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/**
 * 06 §5.7 빠른 검색 모달: 가운데 상단(위 12vh), 폭 640px, 제목은 스크린리더에만. 내용(입력·결과·안내 줄)은 부르는 쪽이 그린다
 */
export function CommandDialog({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && typeof document !== 'undefined')
      returnTo.current = document.activeElement as HTMLElement | null;
  }, [open]);
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <D.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            const el = returnTo.current;
            if (el && el.isConnected) {
              e.preventDefault();
              el.focus();
            }
          }}
          className="fixed top-[12vh] left-1/2 z-50 flex max-h-[76vh] w-[calc(100vw-32px)] max-w-[640px] -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-canvas text-primary shadow-modal focus:outline-none"
        >
          <D.Title className="sr-only">{title}</D.Title>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
