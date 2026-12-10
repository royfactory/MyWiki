import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Download, Paperclip } from 'lucide-react';
import { useEditorServices } from '../services.js';

export function formatBytes(n: number | null | undefined, locale = 'ko-KR'): string {
  if (!n && n !== 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: i ? 1 : 0 }).format(v)} ${units[i]}`;
}

/** 06 §5.3 파일 블록: 44px 행, 아이콘 + 이름 + 크기, 호버 bg.muted. 내려받기는 서명 URL(attachment) */
export function FileView({ node, selected }: ReactNodeViewProps) {
  const { t, resolveFileUrl, lang } = useEditorServices();
  const fileId = node.attrs.fileId as string | null;
  const name = (node.attrs.name as string | null) ?? '';
  const download = async () => {
    if (!fileId) return;
    const url = await resolveFileUrl(fileId, 'original');
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <NodeViewWrapper className={`libro-file ${selected ? 'bg-selection' : ''}`} data-drag-handle>
      <Paperclip aria-hidden size={18} strokeWidth={1.75} className="shrink-0 text-secondary" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-ui-body-sm text-tertiary">
        {formatBytes(node.attrs.size as number | null, lang === 'ko' ? 'ko-KR' : 'en-US')}
      </span>
      <button
        type="button"
        contentEditable={false}
        aria-label={`${t('file.download')}: ${name}`}
        onClick={() => void download()}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-canvas hover:text-primary focus-visible:outline-2 focus-visible:outline-focus"
      >
        <Download aria-hidden size={16} />
      </button>
    </NodeViewWrapper>
  );
}
