import * as P from '@radix-ui/react-popover';
import type { ReactNode } from 'react';
import { cn } from '../cn.js';

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  /** 팝오버의 접근 가능한 이름 */
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
  onCloseAutoFocus?: (e: Event) => void;
}

/** 06 §5.1 Popover: 모서리 10px, shadow.menu, Esc·바깥 클릭으로 닫고 트리거로 포커스 복귀(Radix) */
export function Popover({
  trigger,
  children,
  label,
  open,
  onOpenChange,
  side = 'bottom',
  align = 'start',
  className,
  onCloseAutoFocus,
}: PopoverProps) {
  return (
    <P.Root {...(open !== undefined ? { open } : {})} {...(onOpenChange ? { onOpenChange } : {})}>
      <P.Trigger asChild>{trigger}</P.Trigger>
      <P.Portal>
        <P.Content
          aria-label={label}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
          className={cn(
            'z-50 rounded-lg bg-canvas text-primary shadow-menu focus:outline-none',
            className,
          )}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
