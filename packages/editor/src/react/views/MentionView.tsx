import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { FileText } from 'lucide-react';
import { useEditorServices } from '../services.js';
import { PageIconImage } from './PageIconImage.js';

/** 06 §5.3 사람 멘션 칩(bg.mention, 나는 bg.mention-me)·페이지 멘션(아이콘 + 제목)·날짜 */
export function MentionView({ node }: ReactNodeViewProps) {
  const { t, usePageInfo, navigate, userId, lang, pageHref } = useEditorServices();
  const kind = node.attrs.kind as string;
  const id = node.attrs.id as string | null;
  const label = (node.attrs.label as string | null) ?? '';
  const page = usePageInfo(kind === 'page' ? id : null);
  if (kind === 'page') {
    const missing = page?.missing ?? false;
    return (
      <NodeViewWrapper as="span" className="libro-mention" data-kind="page">
        <a
          href={id ? pageHref(id) : undefined}
          onClick={(e) => {
            e.preventDefault();
            if (id && !missing) navigate(`/p/${id}`);
          }}
          className={missing ? 'text-tertiary no-underline' : page?.trashed ? 'line-through' : ''}
        >
          {page?.iconFileId && !missing ? (
            <PageIconImage
              fileId={page.iconFileId}
              size={16}
              className="mr-0.5 align-[-3px]"
              fallback={<FileText aria-hidden size={14} className="mr-0.5 inline align-[-2px]" />}
            />
          ) : page?.emoji ? (
            <span aria-hidden>{page.emoji} </span>
          ) : (
            <FileText aria-hidden size={14} className="mr-0.5 inline align-[-2px]" />
          )}
          {missing ? t('pageRef.noAccess') : page?.title || label || t('pageRef.untitled')}
        </a>
      </NodeViewWrapper>
    );
  }
  if (kind === 'date') {
    const date = node.attrs.date as string | null;
    const text = date
      ? new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', {
          dateStyle: 'medium',
          timeZone: 'UTC',
        }).format(new Date(`${date}T00:00:00Z`))
      : label;
    return (
      <NodeViewWrapper as="span" className="libro-mention" data-kind="date">
        @{text}
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="span"
      className="libro-mention"
      data-kind="user"
      data-me={id && id === userId ? 'true' : undefined}
    >
      @{label}
    </NodeViewWrapper>
  );
}
