import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../cn.js';

/** 아이콘만 있는 버튼은 반드시 label(aria-label)을 받는다. 툴팁은 Tooltip으로 감싼다 */
export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-label'
> {
  label: string;
  icon: ReactNode;
  /** 06 §5.2 트리 행 20px, 편집기 핸들 24px, 툴바 28px, 상단 바 32px */
  size?: 20 | 24 | 28 | 32;
  /** sidebar: 딥 블루 면 위(흰 포커스 링) */
  tone?: 'default' | 'sidebar';
  /** 토글 버튼의 눌림 상태 → aria-pressed */
  pressed?: boolean;
}

const SIZE = { 20: 'size-5', 24: 'size-6', 28: 'size-7', 32: 'size-8' } as const;

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, size = 28, tone = 'default', pressed, className, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-sm transition-colors duration-[var(--motion-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
        SIZE[size],
        tone === 'sidebar'
          ? 'text-on-sidebar hover:bg-sidebar-hover focus-visible:outline-focus-sidebar'
          : 'text-secondary hover:bg-muted hover:text-primary focus-visible:outline-focus',
        pressed && tone !== 'sidebar' && 'bg-mention text-link hover:bg-mention hover:text-link',
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
});
