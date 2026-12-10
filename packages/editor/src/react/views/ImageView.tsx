import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { AlignCenter, AlignLeft, AlignRight, Maximize2 } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEditorServices } from '../services.js';

const MIN_WIDTH = 80;

/** FILE-02 이미지 블록: 서명 URL로 표시, 좌우 리사이즈(최소 80px), 정렬, 캡션, 크게 보기(라이트박스) */
export function ImageView({ node, updateAttributes, editor, selected }: ReactNodeViewProps) {
  const { t, resolveFileUrl, openImage } = useEditorServices();
  const fileId = node.attrs.fileId as string | null;
  const width = node.attrs.width as number | null;
  const align = (node.attrs.align as string | null) ?? 'center';
  const alt = (node.attrs.alt as string | null) ?? '';
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const editable = editor.isEditable;

  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (!fileId) return;
    resolveFileUrl(fileId, 'thumb1200')
      .then((u) => alive && setSrc(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [fileId, resolveFileUrl]);

  const startResize = (side: 'left' | 'right') => (e: React.PointerEvent) => {
    if (!editable) return;
    e.preventDefault();
    const startX = e.clientX;
    const start = frame.current?.getBoundingClientRect().width ?? width ?? 400;
    const max = frame.current?.parentElement?.getBoundingClientRect().width ?? 2000;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (side === 'left' ? -1 : 1) * (align === 'center' ? 2 : 1);
      setDragWidth(Math.round(Math.min(max, Math.max(MIN_WIDTH, start + dx))));
    };
    const onUp = (ev: PointerEvent) => {
      onMove(ev);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragWidth((w) => {
        if (w) updateAttributes({ width: w });
        return null;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const onResizeKey = (e: ReactKeyboardEvent) => {
    const cur = width ?? frame.current?.getBoundingClientRect().width ?? 400;
    if (e.key === 'ArrowLeft')
      updateAttributes({ width: Math.max(MIN_WIDTH, Math.round(cur - 16)) });
    else if (e.key === 'ArrowRight') updateAttributes({ width: Math.round(cur + 16) });
    else return;
    e.preventDefault();
  };

  const w = dragWidth ?? width;
  const justify =
    align === 'left' ? 'justify-start' : align === 'right' ? 'justify-end' : 'justify-center';
  return (
    <NodeViewWrapper as="figure" className="libro-image group/img" data-align={align}>
      <div className={`flex ${justify}`}>
        <div
          ref={frame}
          className={`relative max-w-full ${selected ? 'outline-2 outline-offset-2 outline-focus' : ''}`}
          style={{ width: w ?? undefined }}
          contentEditable={false}
        >
          {src && !failed ? (
            <img
              src={src}
              alt={alt}
              draggable={false}
              onError={() => {
                // 서명 URL이 만료됐으면 한 번 새로 받는다 (FILE-03 5분)
                if (fileId)
                  resolveFileUrl(fileId, 'original')
                    .then(setSrc)
                    .catch(() => setFailed(true));
              }}
              className="block w-full rounded-xs"
            />
          ) : (
            <div
              role="img"
              aria-label={alt || t('image.alt')}
              className="libro-image-frame flex items-center justify-center text-ui-caption text-tertiary"
            >
              {failed ? t('image.failed') : t('image.loading')}
            </div>
          )}
          {editable && (
            <>
              {(['left', 'right'] as const).map((side) => (
                <span
                  key={side}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('image.resize')}
                  aria-valuenow={Math.round(w ?? 0)}
                  aria-valuemin={MIN_WIDTH}
                  tabIndex={0}
                  onPointerDown={startResize(side)}
                  onKeyDown={onResizeKey}
                  className={`absolute top-1/2 h-12 w-1.5 -translate-y-1/2 cursor-col-resize rounded-full bg-tooltip opacity-0 group-hover/img:opacity-70 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-focus ${side === 'left' ? 'left-1' : 'right-1'}`}
                />
              ))}
              <div className="absolute top-2 right-2 flex gap-0.5 rounded-sm bg-canvas p-0.5 opacity-0 shadow-menu group-focus-within/img:opacity-100 group-hover/img:opacity-100">
                {(
                  [
                    ['left', AlignLeft, 'image.alignLeft'],
                    ['center', AlignCenter, 'image.alignCenter'],
                    ['right', AlignRight, 'image.alignRight'],
                  ] as const
                ).map(([a, Icon, label]) => (
                  <button
                    key={a}
                    type="button"
                    aria-label={t(label)}
                    aria-pressed={align === a}
                    onClick={() => updateAttributes({ align: a })}
                    className="inline-flex size-6 items-center justify-center rounded-xs text-secondary hover:bg-muted aria-pressed:text-link focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <Icon aria-hidden size={14} />
                  </button>
                ))}
                {openImage && fileId && (
                  <button
                    type="button"
                    aria-label={t('image.open')}
                    onClick={() => openImage(fileId, alt)}
                    className="inline-flex size-6 items-center justify-center rounded-xs text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <Maximize2 aria-hidden size={14} />
                  </button>
                )}
              </div>
            </>
          )}
          {!editable && openImage && fileId && (
            <button
              type="button"
              aria-label={t('image.open')}
              onClick={() => openImage(fileId, alt)}
              className="absolute inset-0 cursor-zoom-in"
            />
          )}
        </div>
      </div>
      <Caption
        value={(node.attrs.caption as string | null) ?? ''}
        editable={editable}
        placeholder={t('image.caption')}
        onChange={(caption) => updateAttributes({ caption: caption || null })}
        align={align}
      />
    </NodeViewWrapper>
  );
}

function Caption({
  value,
  editable,
  placeholder,
  onChange,
  align,
}: {
  value: string;
  editable: boolean;
  placeholder: string;
  onChange: (v: string) => void;
  align: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const textAlign =
    align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center';
  if (!editable) return value ? <figcaption className={textAlign}>{value}</figcaption> : null;
  return (
    <figcaption contentEditable={false} className={textAlign}>
      <input
        value={draft}
        aria-label={placeholder}
        placeholder={placeholder}
        maxLength={2000}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onChange(draft)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        className={`w-full border-0 bg-transparent p-0 text-ui-body-sm text-secondary placeholder:text-placeholder focus:outline-none ${textAlign} ${value ? '' : 'opacity-0 group-hover/img:opacity-100 focus:opacity-100'}`}
      />
    </figcaption>
  );
}
