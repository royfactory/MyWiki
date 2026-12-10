import { cn } from '../cn.js';

export interface SkeletonProps {
  className?: string;
  width?: number | string;
  height?: number | string;
  /** 원형 (아바타 자리) */
  circle?: boolean;
}

/** 06 §5.1 Skeleton: bg.subtle 막대. 장식이므로 스크린리더에서 숨긴다(불러오는 중 안내는 부모가 aria-busy로) */
export function Skeleton({ className, width, height = 12, circle }: SkeletonProps) {
  return (
    <span
      aria-hidden
      className={cn(
        'block animate-pulse bg-subtle motion-reduce:animate-none',
        circle ? 'rounded-full' : 'rounded-xs',
        className,
      )}
      style={{ width, height }}
    />
  );
}
