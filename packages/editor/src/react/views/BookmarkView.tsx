import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Globe } from 'lucide-react';
import { isExternalUrl } from '../../href.js';
import { bookmarkDomain } from '../../schema/nodes/bookmark.js';
import { useEditorServices } from '../services.js';

/** 06 §5.3 북마크 카드: 높이 96px, 제목(MVP는 도메인)·URL. 링크 미리보기(외부 요청)는 Phase 2 */
export function BookmarkView({ node, selected }: ReactNodeViewProps) {
  const { t } = useEditorServices();
  const url = isExternalUrl(node.attrs.url) ? (node.attrs.url as string) : '';
  const domain = bookmarkDomain(url) || url;
  return (
    <NodeViewWrapper
      className={`libro-bookmark ${selected ? 'ProseMirror-selectednode' : ''}`}
      data-drag-handle
    >
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer nofollow"
        contentEditable={false}
        aria-label={t('bookmark.open', { domain })}
      >
        <Globe aria-hidden size={20} strokeWidth={1.75} className="libro-bookmark-icon" />
        <span className="libro-bookmark-text">
          <span className="libro-bookmark-title">{domain}</span>
          <span className="libro-bookmark-url">{url}</span>
        </span>
      </a>
    </NodeViewWrapper>
  );
}
