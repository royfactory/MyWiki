import { Extension, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';

// CMT-01 인라인 댓글 위치 (ADR-08): 문서 밖에 저장한다. start/end = base64(Y.encodeRelativePosition(본문 fragment 기준)).
// 다른 사람이 앞에 글자를 넣어도 Yjs 위치라 따라간다. 풀리지 않으면(범위가 지워짐) "원문이 삭제됨"

export interface InlineAnchorValue {
  blockId: string;
  start: string;
  end: string;
  quote: string;
}
export interface CommentMark {
  id: string;
  kind: 'inline' | 'block';
  anchor: InlineAnchorValue | { blockId: string };
  resolved?: boolean;
}

const toB64 = (u8: Uint8Array) => {
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function binding(state: EditorState) {
  const b = ySyncPluginKey.getState(state)?.binding;
  return b && b.type && b.doc ? b : null;
}

function blockIdAround(state: EditorState, pos: number): string | null {
  const $p = state.doc.resolve(pos);
  for (let d = $p.depth; d > 0; d--) {
    const id = $p.node(d).attrs.blockId;
    if (typeof id === 'string') return id;
  }
  return null;
}

/** 지금 선택으로 인라인 댓글 위치를 만든다. 공동 편집 연결이 없거나 선택이 비면 null */
export function createInlineAnchor(editor: Editor): InlineAnchorValue | null {
  const { state } = editor;
  const { from, to, empty } = state.selection;
  const b = binding(state);
  if (empty || !b) return null;
  const blockId = blockIdAround(state, from);
  if (!blockId) return null;
  const start = absolutePositionToRelativePosition(from, b.type, b.mapping);
  const end = absolutePositionToRelativePosition(to, b.type, b.mapping);
  return {
    blockId,
    start: toB64(Y.encodeRelativePosition(start)),
    end: toB64(Y.encodeRelativePosition(end)),
    quote: state.doc.textBetween(from, to, ' ').slice(0, 500),
  };
}

/** 위치 → 문서 범위. 원문이 지워졌으면 null */
export function resolveAnchor(
  state: EditorState,
  anchor: InlineAnchorValue,
): { from: number; to: number } | null {
  const b = binding(state);
  if (!b) return null;
  try {
    const from = relativePositionToAbsolutePosition(
      b.doc,
      b.type,
      Y.decodeRelativePosition(fromB64(anchor.start)),
      b.mapping,
    );
    const to = relativePositionToAbsolutePosition(
      b.doc,
      b.type,
      Y.decodeRelativePosition(fromB64(anchor.end)),
      b.mapping,
    );
    if (from === null || to === null || to <= from) return null;
    return { from, to };
  } catch {
    return null;
  }
}

function findBlock(doc: PMNode, blockId: string): { pos: number; node: PMNode } | null {
  let hit: { pos: number; node: PMNode } | null = null;
  doc.descendants((node, pos) => {
    if (hit) return false;
    if (node.attrs.blockId === blockId) {
      hit = { pos, node };
      return false;
    }
    return true;
  });
  return hit;
}

interface CommentsState {
  marks: CommentMark[];
  activeId: string | null;
  deco: DecorationSet;
}
export const commentsKey = new PluginKey<CommentsState>('libroComments');

/** 작성 중인 새 스레드(아직 저장 전)의 범위 표시용 id */
export const DRAFT_ID = '__draft';

/** pos가 들어 있는 (해결되지 않은) 스레드 */
export function threadAt(state: EditorState, pos: number): string | null {
  const st = commentsKey.getState(state);
  if (!st) return null;
  for (const m of st.marks) {
    if (m.resolved || m.id === DRAFT_ID) continue;
    if (m.kind === 'inline' && 'start' in m.anchor) {
      const r = resolveAnchor(state, m.anchor);
      if (r && pos >= r.from && pos <= r.to) return m.id;
    } else {
      const b = findBlock(state.doc, m.anchor.blockId);
      if (b && pos >= b.pos && pos <= b.pos + b.node.nodeSize) return m.id;
    }
  }
  return null;
}

function build(
  state: EditorState,
  marks: CommentMark[],
  activeId: string | null,
  hint: string,
): DecorationSet {
  const decos: Decoration[] = [];
  for (const m of marks) {
    if (m.resolved) continue;
    const cls = `libro-comment${m.id === activeId ? ' libro-comment-active' : ''}`;
    if (m.kind === 'inline' && 'start' in m.anchor) {
      const r = resolveAnchor(state, m.anchor);
      if (r)
        decos.push(
          Decoration.inline(r.from, r.to, {
            class: cls,
            'data-thread-id': m.id,
            ...(m.id === DRAFT_ID ? {} : { title: hint }),
          }),
        );
    } else {
      const b = findBlock(state.doc, m.anchor.blockId);
      if (b)
        decos.push(
          Decoration.node(b.pos, b.pos + b.node.nodeSize, {
            class: `libro-block-comment${m.id === activeId ? ' libro-comment-active' : ''}`,
            'data-block-thread-id': m.id,
          }),
        );
    }
  }
  return DecorationSet.create(state.doc, decos);
}

/** 스레드 목록·열린 스레드를 편집기에 알린다 (웹이 댓글 캐시가 바뀔 때마다 부른다) */
export function setCommentMarks(editor: Editor, marks: CommentMark[], activeId: string | null) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(
    editor.state.tr.setMeta(commentsKey, { marks, activeId }).setMeta('addToHistory', false),
  );
}

export const CommentHighlights = Extension.create<{
  onOpen: (threadId: string) => void;
  hint: string;
}>({
  name: 'libroComments',
  addOptions() {
    return { onOpen: () => {}, hint: '' };
  },
  addProseMirrorPlugins() {
    const onOpen = (id: string) => this.options.onOpen(id);
    const hint = this.options.hint;
    return [
      new Plugin<CommentsState>({
        key: commentsKey,
        state: {
          init: (): CommentsState => ({ marks: [], activeId: null, deco: DecorationSet.empty }),
          apply(tr, prev, _old, state) {
            const meta = tr.getMeta(commentsKey) as
              { marks: CommentMark[]; activeId: string | null } | undefined;
            if (meta) return { ...meta, deco: build(state, meta.marks, meta.activeId, hint) };
            // 본문이 바뀌면 Yjs 위치로 다시 풀어 그린다 (원격 변경도 따라감)
            if (tr.docChanged && prev.marks.length)
              return { ...prev, deco: build(state, prev.marks, prev.activeId, hint) };
            return prev;
          },
        },
        props: {
          decorations: (state) => commentsKey.getState(state)?.deco ?? null,
          handleDOMEvents: {
            // 강조 범위·블록 댓글 표시를 누르면 그 스레드를 연다 (글자 선택은 그대로)
            click: (_view, event) => {
              const el = (event.target as HTMLElement).closest(
                '[data-thread-id],[data-block-thread-id]',
              );
              const id =
                el?.getAttribute('data-thread-id') ?? el?.getAttribute('data-block-thread-id');
              if (id && id !== DRAFT_ID) onOpen(id);
              return false;
            },
          },
          handleKeyDown: (view, event) => {
            // 키보드: 캐럿이 댓글 범위 안이면 Alt+Enter로 스레드 열기
            if (event.key !== 'Enter' || !event.altKey || event.isComposing) return false;
            const id = threadAt(view.state, view.state.selection.from);
            if (!id) return false;
            onOpen(id);
            return true;
          },
        },
      }),
    ];
  },
});
