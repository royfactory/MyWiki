import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../cn.js';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** 라벨을 화면에서 숨기고 스크린리더에만 (검색창 등) */
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string | null | undefined;
  /** 입력창 왼쪽 아이콘 */
  leading?: ReactNode;
}

/** 06 §5.1 Input: 라벨 위, 도움말·오류 아래. 높이 32px, 모서리 6px, 테두리 border.strong */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hideLabel, hint, error, leading, className, id, ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const describedBy =
    [error && `${inputId}-error`, hint && `${inputId}-hint`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label
        htmlFor={inputId}
        className={hideLabel ? 'sr-only' : 'text-ui-body-sm font-semibold text-primary'}
      >
        {label}
      </label>
      <div className="relative flex items-center">
        {leading && (
          <span aria-hidden className="pointer-events-none absolute left-2.5 text-tertiary">
            {leading}
          </span>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'h-8 w-full rounded-sm border bg-canvas px-2.5 text-ui-body text-primary placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50',
            leading && 'pl-8',
            error ? 'border-action-danger' : 'border-line-strong',
          )}
          {...rest}
        />
      </div>
      {hint && (
        <p id={`${inputId}-hint`} className="text-ui-caption text-tertiary">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${inputId}-error`} className="text-ui-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
});
