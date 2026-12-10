import { useEffect, useState } from 'react';
import { useMaybeEditorServices } from '../services.js';

/**
 * PAGE-02 업로드 이미지 아이콘 (`{type:'file'}`): 서명 URL(thumb400)로 정사각 표시. URL을 받기 전·실패하면 `fallback`
 */
export function PageIconImage({
  fileId,
  size,
  fallback,
  className,
}: {
  fileId: string;
  size: number;
  fallback: React.ReactNode;
  className?: string;
}) {
  const resolveFileUrl = useMaybeEditorServices()?.resolveFileUrl;
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    if (!resolveFileUrl) return;
    resolveFileUrl(fileId, 'thumb400')
      .then((u) => alive && setSrc(u))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [fileId, resolveFileUrl]);
  if (!src) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={`inline-block shrink-0 rounded-xs object-cover ${className ?? ''}`}
    />
  );
}
