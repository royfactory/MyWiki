import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Database } from 'lucide-react';
import { useCallback } from 'react';
import { useEditorServices } from '../services.js';

/**
 * DB-01 인라인 DB 블록 (06 §5.3 "인라인 DB": §5.6 보기를 본문 폭 안에, 표는 가로 스크롤).
 * 보기 내용은 웹이 services.renderDatabase로 그린다. 블록 선택·끌기는 블록 핸들(BlockHandle)이 맡고,
 * 보기 안의 클릭·키 입력은 편집기로 넘기지 않는다(DB_STOP_EVENT)
 */
export function DatabaseViewBlock({
  node,
  selected,
  editor,
  updateAttributes,
}: ReactNodeViewProps) {
  const { t, renderDatabase } = useEditorServices();
  const databaseId = (node.attrs.databaseId as string | null) ?? null;
  const viewId = (node.attrs.viewId as string | null) ?? null;
  const editable = editor.isEditable;
  const onViewChange = useCallback(
    (id: string) => {
      if (editable && id !== viewId) updateAttributes({ viewId: id });
    },
    [editable, viewId, updateAttributes],
  );
  return (
    <NodeViewWrapper
      className={`libro-database-view ${selected ? 'ProseMirror-selectednode' : ''}`}
      data-type="database-view"
    >
      <div contentEditable={false} className="libro-db-body" data-libro-db-body="">
        {databaseId && renderDatabase ? (
          renderDatabase({ databaseId, viewId, editable, onViewChange })
        ) : (
          <div className="libro-database-view-label">
            <Database aria-hidden size={16} strokeWidth={1.75} />
            {t('dbView.label')}
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

/** 보기 안(.libro-db-body)의 이벤트는 노드 뷰가 처리한다 → ProseMirror가 선택·포커스를 가져가지 않게 */
export function dbStopEvent({ event }: { event: Event }): boolean {
  const target = event.target as Element | null;
  return !!target?.closest?.('[data-libro-db-body]');
}
