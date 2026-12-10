import { useState } from 'react';
import { cn } from '../cn.js';

const COLORS = [
  'bg-collab-1',
  'bg-collab-2',
  'bg-collab-3',
  'bg-collab-4',
  'bg-collab-5',
  'bg-collab-6',
  'bg-collab-7',
  'bg-collab-8',
] as const;

/** 06 §2.4 사용자 ID 해시 → 8색 중 하나 (1~8). 협업자 커서와 아바타가 같은 색을 쓴다 */
export function collabColorIndex(userId: string): number {
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h % COLORS.length) + 1;
}

export function initials(name: string): string {
  const t = name.trim();
  if (!t) return '?';
  // 한글 이름은 마지막 두 글자(이름), 영문은 첫 글자
  return /[가-힣]/.test(t) ? [...t.replace(/\s/g, '')].slice(-2).join('') : t[0]!.toUpperCase();
}

export interface AvatarProps {
  userId: string;
  name: string;
  src?: string | null;
  /** 06 §5.1 20/24/32 (+ 프로필 72) */
  size?: 20 | 24 | 32 | 72;
  className?: string;
  /** 이름이 옆에 글자로 없으면 true → 이미지에 이름을 읽힌다 */
  labelled?: boolean;
}

export function Avatar({ userId, name, src, size = 24, className, labelled }: AvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const font =
    size <= 20
      ? 'text-ui-avatar-xs'
      : size <= 24
        ? 'text-ui-avatar-sm'
        : size <= 32
          ? 'text-ui-caption'
          : 'text-ui-avatar-lg';
  if (src && failed !== src)
    return (
      <img
        src={src}
        alt={labelled ? name : ''}
        width={size}
        height={size}
        onError={() => setFailed(src)}
        className={cn('shrink-0 rounded-full object-cover', className)}
      />
    );
  return (
    <span
      role={labelled ? 'img' : undefined}
      aria-label={labelled ? name : undefined}
      aria-hidden={labelled ? undefined : true}
      data-initials={initials(name)}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold text-collab-label before:content-[attr(data-initials)]',
        COLORS[collabColorIndex(userId) - 1],
        font,
        className,
      )}
      style={{ width: size, height: size }}
    />
  );
}
