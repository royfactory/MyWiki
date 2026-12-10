import * as T from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';

export interface TooltipProps {
  /** 비어 있으면 툴팁 없이 children만 */
  content: ReactNode;
  /** 포커스 받을 수 있는 요소 하나 */
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** 단축키 표시 (예: "Ctrl+\\") */
  shortcut?: string;
}

/** 앱 루트에 한 번. 06 §5.1 지연 500ms */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <T.Provider delayDuration={500} skipDelayDuration={300}>
      {children}
    </T.Provider>
  );
}

/** 06 §5.1 Tooltip: 마우스·키보드 포커스 모두에서 열리고 Esc로 닫힌다(Radix) */
export function Tooltip({ content, children, side = 'top', shortcut }: TooltipProps) {
  if (content === null || content === undefined || content === '') return <>{children}</>;
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex max-w-xs items-center gap-2 rounded-sm border border-line-floating bg-tooltip px-2 py-1 text-ui-caption text-on-tooltip shadow-menu"
        >
          <span>{content}</span>
          {shortcut && <kbd className="font-sans opacity-75">{shortcut}</kbd>}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
