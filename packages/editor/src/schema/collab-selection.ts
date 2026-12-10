import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap';

/**
 * COL-01 (QA B5) 원격 변경 뒤 내 커서 위치 바로잡기.
 *
 * @tiptap/y-tiptap 3.3.2는 원격 변경 뒤 선택을 되돌릴 때, 커서가 있던 문단의 글자가 바뀌기만 해도
 * "구조가 바뀌어 잘못 풀렸다"고 보고(`isMisresolvedAfterStructuralChange`) 옛 절대 위치(같은 문단의 같은 offset)로 되돌린다.
 * 그래서 같은 문단 앞쪽에 상대 글자가 들어오면 커서가 내 글자 앞으로 밀려 내가 치는 글자가 거꾸로 쌓인다("]CBA[").
 *
 * 여기서는 바인딩이 변경 직전에 잡아 둔 Yjs 상대 위치(beforeTransactionSelection)를 그대로 풀어,
 * 같은 블록(blockId) 안 텍스트 위치로 풀리면 그 위치를 쓴다. 다른 블록으로 풀리거나 못 풀면 라이브러리 결과를 둔다
 * (블록 이동·삭제 같은 구조 변경은 라이브러리의 복구 규칙이 맞다).
 */
type Binding = {
  doc: Parameters<typeof relativePositionToAbsolutePosition>[0];
  type: Parameters<typeof relativePositionToAbsolutePosition>[1];
  mapping: Parameters<typeof relativePositionToAbsolutePosition>[3];
  beforeTransactionSelection: {
    type: string;
    anchor: Parameters<typeof relativePositionToAbsolutePosition>[2] | null;
    head: Parameters<typeof relativePositionToAbsolutePosition>[2] | null;
    absAnchor?: number;
    absHead?: number;
  } | null;
};

const blockIdAt = (state: EditorState, pos: number): string | null => {
  if (pos < 0 || pos > state.doc.content.size) return null;
  const $p = state.doc.resolve(pos);
  if (!$p.parent.isTextblock) return null;
  for (let d = $p.depth; d > 0; d--) {
    const id = $p.node(d).attrs.blockId;
    if (typeof id === 'string' && id) return id;
  }
  return null;
};

export const CollabSelectionFix = Extension.create({
  name: 'libroCollabSelection',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('libroCollabSelection'),
        appendTransaction: (trs, oldState, newState) => {
          const remote = trs.find((tr) => {
            const m = tr.getMeta(ySyncPluginKey) as
              { isChangeOrigin?: boolean; isUndoRedoOperation?: boolean } | undefined;
            return m?.isChangeOrigin && !m.isUndoRedoOperation && tr.docChanged;
          });
          if (!remote) return null;
          const b = ySyncPluginKey.getState(newState)?.binding as Binding | undefined;
          const rel = b?.beforeTransactionSelection;
          if (!b || !rel || rel.type !== 'text' || !rel.anchor || !rel.head) return null;
          if (!(oldState.selection instanceof TextSelection)) return null;
          let anchor: number | null;
          let head: number | null;
          try {
            anchor = relativePositionToAbsolutePosition(b.doc, b.type, rel.anchor, b.mapping);
            head = relativePositionToAbsolutePosition(b.doc, b.type, rel.head, b.mapping);
          } catch {
            return null;
          }
          if (anchor === null || head === null) return null;
          // 같은 블록 안에서만 (옛 선택의 블록 = 새로 푼 위치의 블록)
          const oldA = blockIdAt(oldState, oldState.selection.anchor);
          const oldH = blockIdAt(oldState, oldState.selection.head);
          if (!oldA || oldA !== blockIdAt(newState, anchor)) return null;
          if (!oldH || oldH !== blockIdAt(newState, head)) return null;
          const sel = newState.selection;
          if (sel.anchor === anchor && sel.head === head) return null;
          return newState.tr
            .setSelection(TextSelection.create(newState.doc, anchor, head))
            .setMeta('addToHistory', false);
        },
      }),
    ];
  },
});
