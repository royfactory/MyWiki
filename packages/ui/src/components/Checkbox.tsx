import * as C from '@radix-ui/react-checkbox';
import { Check } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../cn.js';

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** 보이는 라벨. 없으면 ariaLabel 필수 */
  label?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  /** 표 안처럼 방향키로만 닿게 할 때 -1 (DB-03 탭 정지 규칙) */
  tabIndex?: number;
}

/** 06 §5.3 할 일 체크박스와 같은 모양: 16px, 모서리 4px, border.strong, 체크되면 action.primary + 흰 체크 */
export function Checkbox({
  checked,
  onCheckedChange,
  label,
  ariaLabel,
  disabled,
  className,
  tabIndex,
}: CheckboxProps) {
  const id = useId();
  return (
    <span className={cn('inline-flex items-center gap-2 text-ui-body text-primary', className)}>
      <C.Root
        id={id}
        checked={checked}
        disabled={disabled}
        {...(tabIndex !== undefined ? { tabIndex } : {})}
        aria-label={label ? undefined : ariaLabel}
        onCheckedChange={(v) => onCheckedChange(v === true)}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs border border-line-strong bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50 data-[state=checked]:border-action-primary data-[state=checked]:bg-action-primary"
      >
        <C.Indicator className="text-on-brand">
          <Check size={12} strokeWidth={3} aria-hidden />
        </C.Indicator>
      </C.Root>
      {label && <label htmlFor={id}>{label}</label>}
    </span>
  );
}
