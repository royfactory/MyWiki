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
  /** Esc로 닫기 전에: e.preventDefault()면 닫지 않는다 (편집기 안 Esc·변경 확인) */
  onEscapeKeyDown?: (e: KeyboardEvent) => void;
  /** 바깥 클릭·포커스로 닫기 전에: e.preventDefault()면 닫지 않는다 (바깥에 뜬 편집기 메뉴) */
  onInteractOutside?: (e: Event) => void;
}

const WIDTH = {
  sm: 'max-w-[400px]',
  md: 'max-w-[480px]',
  lg: 'max-w-[640px]',
  xl: 'max-w-[960px]',
} as const;

/**
 * 06 §5.1 대화상자를 닫은 뒤 돌아갈 곳 (M3·ADM 검토 H1).
 * - 메뉴 항목으로 열었으면 항목은 곧 사라지므로 그 메뉴의 트리거를 기억한다
 * - 닫을 때 그것도 사라졌으면(행 삭제·숨김) 같은 목록의 같은 자리 행 → 목록 → 화면 제목(h1) 순으로
 */
export interface ReturnTarget {
  el: HTMLElement | null;
  row: Element | null;
  list: Element | null;
  index: number;
}
export function rememberReturnTarget(active: Element | null): ReturnTarget {
  let el = active as HTMLElement | null;
  const menu = el?.closest('[role="menu"]');
  if (menu?.id) {
    const trigger = Array.from(document.querySelectorAll<HTMLElement>('[aria-controls]')).find(
      (x) => x.getAttribute('aria-controls') === menu.id,
    );
    if (trigger) el = trigger;
  }
  const row = el?.closest('li, tr, [role="row"], [role="treeitem"]') ?? null;
  const list = row?.parentElement ?? null;
  const index = row && list ? Array.prototype.indexOf.call(list.children, row) : -1;
  return { el, row, list, index };
}
/** 돌아간 요소가 곧 지워지면(삭제 응답 뒤 목록 갱신) 포커스가 body로 빠지지 않게 같은 자리로 다시 옮긴다 (5초까지) */
function watchRemoval(t: ReturnTarget) {
  if (typeof MutationObserver === 'undefined') return;
  const el = t.el;
  const obs = new MutationObserver(() => {
    if (el && !el.isConnected) {
      obs.disconnect();
      const active = document.activeElement;
      if (!active || active === document.body) restoreFocus({ ...t, el: null });
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => obs.disconnect(), 5000);
}
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
export function restoreFocus(t: ReturnTarget): boolean {
  if (t.el?.isConnected) {
    t.el.focus();
    watchRemoval(t);
    return true;
  }
  if (t.list?.isConnected) {
    const rows = Array.from(t.list.children);
    const row = rows[Math.min(Math.max(t.index, 0), rows.length - 1)];
    const target = row?.querySelector<HTMLElement>(FOCUSABLE) ?? (row as HTMLElement | undefined);
    if (target && target.matches(FOCUSABLE)) {
      target.focus();
      return true;
    }
    if (t.list instanceof HTMLElement && t.list.tabIndex >= 0) {
      t.list.focus();
      return true;
    }
  }
  const h1 = document.querySelector<HTMLElement>('main h1, h1');
  if (h1) {
    if (!h1.hasAttribute('tabindex')) h1.tabIndex = -1;
    h1.focus();
    return true;
  }
  return false;
}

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
  onEscapeKeyDown,
  onInteractOutside,
}: DialogProps) {
  // 트리거 없이(상태로) 열어도 닫힐 때 연 요소로 포커스를 돌려준다 (Radix 기본은 Dialog.Trigger로만 돌려준다)
  const returnTo = useRef<ReturnTarget | null>(null);
  useLayoutEffect(() => {
    if (open && typeof document !== 'undefined')
      returnTo.current = rememberReturnTarget(document.activeElement);
  }, [open]);
  const hasBody = children !== undefined && children !== null && children !== false;
  const closeAutoFocus =
    onCloseAutoFocus ??
    ((e: Event) => {
      const t = returnTo.current;
      if (!t) return;
      e.preventDefault();
      // 닫히며 지워진 행이 DOM에서 빠진 뒤에 고른다
      requestAnimationFrame(() => restoreFocus(t));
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
          {...(onEscapeKeyDown ? { onEscapeKeyDown } : {})}
          {...(onInteractOutside ? { onInteractOutside } : {})}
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
  const returnTo = useRef<ReturnTarget | null>(null);
  useLayoutEffect(() => {
    if (open && typeof document !== 'undefined')
      returnTo.current = rememberReturnTarget(document.activeElement);
  }, [open]);
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <D.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            const t = returnTo.current;
            if (!t) return;
            e.preventDefault();
            requestAnimationFrame(() => restoreFocus(t));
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
