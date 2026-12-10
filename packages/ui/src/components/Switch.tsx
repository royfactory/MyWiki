import * as S from '@radix-ui/react-switch';
import { useId } from 'react';
import { cn } from '../cn.js';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  className?: string;
}

/** 06 §5.1 Switch. role="switch" + aria-checked. 켜짐은 색과 손잡이 위치로 함께 보인다 */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  className,
}: SwitchProps) {
  const id = useId();
  return (
    <div className={cn('flex items-center justify-between gap-4', className)}>
      <div className="min-w-0">
        <label htmlFor={id} className="text-ui-body font-semibold text-primary">
          {label}
        </label>
        {description && (
          <p id={`${id}-desc`} className="text-ui-caption text-secondary">
            {description}
          </p>
        )}
      </div>
      <S.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-describedby={description ? `${id}-desc` : undefined}
        className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-line-strong transition-colors duration-[var(--motion-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-action-primary"
      >
        <S.Thumb className="block size-4 translate-x-0.5 rounded-full bg-canvas transition-transform duration-[var(--motion-fast)] data-[state=checked]:translate-x-[18px]" />
      </S.Root>
    </div>
  );
}
