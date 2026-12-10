import * as T from '@radix-ui/react-tabs';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../cn.js';

/** 06 §5.1 Tabs (밑줄형). 방향키·Home/End (Radix) */
export const Tabs = T.Root;

export function TabsList({
  label,
  className,
  ...rest
}: ComponentPropsWithoutRef<typeof T.List> & { label: string }) {
  return (
    <T.List
      aria-label={label}
      className={cn(
        // 가로 스크롤 영역이 포커스 링(2px)을 자르지 않게 안쪽 여백
        'flex gap-1 overflow-x-auto border-b border-line px-1 pt-1',
        className,
      )}
      {...rest}
    />
  );
}

export function TabsTrigger({ className, ...rest }: ComponentPropsWithoutRef<typeof T.Trigger>) {
  return (
    <T.Trigger
      className={cn(
        '-mb-px h-8 shrink-0 border-b-2 border-transparent px-3 text-ui-body font-semibold whitespace-nowrap text-secondary transition-colors duration-[var(--motion-fast)] hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus data-[state=active]:border-current data-[state=active]:text-primary',
        className,
      )}
      {...rest}
    />
  );
}

export function TabsContent({ className, ...rest }: ComponentPropsWithoutRef<typeof T.Content>) {
  return (
    <T.Content
      className={cn(
        'pt-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        className,
      )}
      {...rest}
    />
  );
}
