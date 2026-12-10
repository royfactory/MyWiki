import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../cn.js';
import { Spinner } from './Spinner.js';

// 06 §5.1 Button: primary / secondary / ghost / danger · 32px(md) · 28px(sm), 모서리 6px
const button = cva(
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 rounded-sm font-semibold whitespace-nowrap transition-colors duration-[var(--motion-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress',
  {
    variants: {
      variant: {
        primary:
          'bg-action-primary text-on-brand hover:bg-action-primary-hover active:bg-action-primary-active',
        secondary: 'border border-line-strong bg-canvas text-primary hover:bg-muted',
        ghost: 'text-primary hover:bg-muted',
        danger: 'bg-action-danger text-on-brand hover:bg-action-danger-hover',
      },
      size: {
        md: 'h-8 px-3 text-ui-body',
        sm: 'h-7 px-2.5 text-ui-body-sm',
      },
      block: { true: 'w-full' },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof button> {
  /** 진행 중: 스피너 + 라벨 유지. disabled 대신 aria-disabled로 막아 포커스가 그 자리에 남는다 */
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, block, loading, disabled, children, onClick, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={cn(button({ variant, size, block }), className)}
      disabled={disabled}
      aria-disabled={loading && !disabled ? true : undefined}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {loading && <Spinner size={14} />}
      {children}
    </button>
  );
});
