import type { JSONContent } from '@libro/editor';
import { LibroEditor } from '@libro/editor/react';
import { useReadOnlyServices } from './editorServices';

/** 읽기 전용 본문 (버전 미리 보기·휴지통 페이지·템플릿 미리 보기). 공동 편집 연결 없음 */
export function ReadOnlyDoc({
  pageId,
  content,
  label,
}: {
  pageId: string;
  content: Record<string, unknown>;
  label: string;
}) {
  const services = useReadOnlyServices(pageId);
  if (!services) return null;
  return (
    <LibroEditor
      key={JSON.stringify(content).length + pageId}
      services={services}
      content={content as JSONContent}
      editable={false}
      ariaLabel={label}
    />
  );
}
