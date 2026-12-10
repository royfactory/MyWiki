import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { FileText, Lock } from 'lucide-react';
import { useEditorServices } from '../services.js';
import { PageIconImage } from './PageIconImage.js';

/** 06 §5.3 하위 페이지·페이지 링크 블록: 행 30px, 아이콘 + 제목 + 밑줄. 권한 없음은 회색 문구, 휴지통은 취소선 */
export function PageRefView({ node, selected }: ReactNodeViewProps) {
  const { t, usePageInfo, navigate, pageHref } = useEditorServices();
  const pageId = node.attrs.pageId as string | null;
  const info = usePageInfo(pageId);
  const missing = info?.missing ?? false;
  const title = missing ? t('pageRef.noAccess') : info?.title || t('pageRef.untitled');
  return (
    <NodeViewWrapper
      className={`libro-page-ref ${selected ? 'bg-selection' : ''}`}
      data-drag-handle
    >
      <a
        href={pageId ? pageHref(pageId) : undefined}
        contentEditable={false}
        onClick={(e) => {
          e.preventDefault();
          if (pageId && !missing) navigate(`/p/${pageId}`);
        }}
        className={`inline-flex min-w-0 items-center gap-1.5 rounded-xs px-0.5 focus-visible:outline-2 focus-visible:outline-focus ${missing ? 'text-tertiary' : ''}`}
      >
        {missing ? (
          <Lock aria-hidden size={16} className="shrink-0" />
        ) : info?.iconFileId ? (
          <PageIconImage
            fileId={info.iconFileId}
            size={18}
            fallback={
              <FileText
                aria-hidden
                size={16}
                strokeWidth={1.75}
                className="shrink-0 text-secondary"
              />
            }
          />
        ) : info?.emoji ? (
          <span aria-hidden className="shrink-0">
            {info.emoji}
          </span>
        ) : (
          <FileText aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-secondary" />
        )}
        <span
          className={`truncate underline decoration-[var(--text-page-link-underline)] underline-offset-2 ${info?.trashed ? 'line-through' : ''}`}
        >
          {title}
        </span>
      </a>
    </NodeViewWrapper>
  );
}
