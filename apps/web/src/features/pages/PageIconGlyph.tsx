import type { PageIcon } from '@libro/shared';
import { cn } from '@libro/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { fileUrl } from '../../api/files';
import { qk } from '../../api/keys';

/**
 * PAGE-02 업로드 이미지 아이콘의 서명 URL (FILE-03). 작은 아이콘은 thumb400(없으면 원본).
 * 서명은 만료가 있으므로 fileUrl의 캐시(만료 30초 전까지)에 맡기고 4분마다 다시 묻는다
 */
export function useIconSrc(icon: PageIcon | null | undefined): string | null {
  const fileId = icon?.type === 'file' ? icon.fileId : null;
  const q = useQuery({
    queryKey: qk.fileUrl(fileId ?? '', 'thumb400'),
    enabled: !!fileId,
    queryFn: () => fileUrl(fileId!, 'thumb400'),
    staleTime: 4 * 60_000,
    refetchInterval: 4 * 60_000,
    retry: false,
  });
  return fileId ? (q.data ?? null) : null;
}

/**
 * 페이지 아이콘 한 곳: 이모지 → 글자, 업로드 이미지 → 정사각 `<img>`(object-cover), 없으면 `fallback`.
 * size = 상자 한 변(px). 이모지 글자 크기는 `emojiClass`로(기본: 상자에 맞춤)
 */
export function PageIconGlyph({
  icon,
  size,
  fallback = null,
  className,
  emojiClass,
}: {
  icon: PageIcon | null | undefined;
  size: number;
  fallback?: ReactNode;
  className?: string;
  emojiClass?: string;
}) {
  const src = useIconSrc(icon);
  if (icon?.type === 'emoji')
    return (
      <span aria-hidden className={cn('leading-none', emojiClass, className)}>
        {icon.value}
      </span>
    );
  if (icon?.type === 'file') {
    if (!src)
      // 서명 URL 전: 같은 크기 빈 상자(배치가 흔들리지 않게)
      return (
        <span
          aria-hidden
          data-icon-loading=""
          style={{ width: size, height: size }}
          className={cn('inline-block shrink-0 rounded-xs bg-muted', className)}
        />
      );
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        width={size}
        height={size}
        data-page-icon="file"
        style={{ width: size, height: size }}
        className={cn(
          'inline-block shrink-0 object-cover',
          size >= 48 ? 'rounded-md' : 'rounded-xs',
          className,
        )}
      />
    );
  }
  return <>{fallback}</>;
}

/**
 * PAGE-02 탭 제목 옆: 업로드 이미지 아이콘이면 브라우저 탭 아이콘(favicon)을 그 이미지로, 떠나면 원래대로.
 * 이모지 아이콘은 탭 제목 글자에 넣지 않는다(06 §11.1 "페이지 제목 - 세아리브로")
 */
export function usePageFavicon(icon: PageIcon | null | undefined, enabled = true) {
  const src = useIconSrc(enabled ? icon : null);
  useEffect(() => {
    if (!src) return;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    const prev = { href: link.getAttribute('href'), type: link.getAttribute('type') };
    link.setAttribute('href', src);
    link.removeAttribute('type');
    return () => {
      if (prev.href !== null) link.setAttribute('href', prev.href);
      if (prev.type !== null) link.setAttribute('type', prev.type);
    };
  }, [src]);
}
