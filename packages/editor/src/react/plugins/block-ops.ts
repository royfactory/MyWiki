import type { Editor } from '@tiptap/core';
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state';

// 블록 단위 동작 (BLK-05): 지금 블록 찾기, 위·아래 이동, 복제, 삭제, 블록 선택 모드

/** 목록 항목은 항목 단위, 그 밖에는 컨테이너(문서·인용·콜아웃·토글 내용·셀)의 직계 자식 블록 */
const ITEM_TYPES = new Set(['listItem', 'taskItem']);
const CONTAINERS = new Set([
  'doc',
  'blockquote',
  'callout',
  'detailsContent',
  'tableCell',
  'tableHeader',
]);

export interface BlockAt {
  pos: number;
  node: PMNode;
  depth: number;
}

export function blockAtResolved($pos: ResolvedPos): BlockAt | null {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d);
    if (ITEM_TYPES.has(node.type.name)) return { pos: $pos.before(d), node, depth: d };
  }
  for (let d = $pos.depth; d > 0; d--) {
    const parent = $pos.node(d - 1);
    if (CONTAINERS.has(parent.type.name) && parent.type.name !== 'tableRow')
      return { pos: $pos.before(d), node: $pos.node(d), depth: d };
  }
  return null;
}

export function currentBlock(editor: Editor): BlockAt | null {
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection && sel.node.isBlock)
    return { pos: sel.from, node: sel.node, depth: sel.$from.depth + 1 };
  return blockAtResolved(sel.$from);
}

export function blockAtPos(editor: Editor, pos: number): BlockAt | null {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return null;
  return { pos, node, depth: editor.state.doc.resolve(pos).depth + 1 };
}

/** 형제 블록과 자리를 바꾼다. 성공하면 새 위치 */
export function moveBlock(editor: Editor, block: BlockAt, dir: -1 | 1): number | null {
  const { state } = editor;
  const $pos = state.doc.resolve(block.pos);
  const parent = $pos.parent;
  const index = $pos.index();
  const siblingIndex = index + dir;
  if (siblingIndex < 0 || siblingIndex >= parent.childCount) return null;
  const sibling = parent.child(siblingIndex);
  const tr = state.tr;
  let newPos: number;
  if (dir === -1) {
    const siblingPos = block.pos - sibling.nodeSize;
    tr.delete(block.pos, block.pos + block.node.nodeSize);
    tr.insert(siblingPos, block.node);
    newPos = siblingPos;
  } else {
    tr.delete(block.pos, block.pos + block.node.nodeSize);
    newPos = block.pos + sibling.nodeSize;
    tr.insert(newPos, block.node);
  }
  restoreSelection(tr, newPos, editor.state.selection instanceof NodeSelection);
  editor.view.dispatch(tr.scrollIntoView());
  return newPos;
}

function restoreSelection(tr: Transaction, pos: number, asNode: boolean) {
  const node = tr.doc.nodeAt(pos);
  if (!node) return;
  if (asNode || node.isAtom) tr.setSelection(NodeSelection.create(tr.doc, pos));
  else tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
}

/** 바로 뒤에 복제. 새 blockId는 BlockIdGuard가 붙인다(BLK-01) */
export function duplicateBlock(editor: Editor, block: BlockAt): void {
  const at = block.pos + block.node.nodeSize;
  const tr = editor.state.tr.insert(at, block.node.copy(block.node.content));
  restoreSelection(tr, at, editor.state.selection instanceof NodeSelection);
  editor.view.dispatch(tr.scrollIntoView());
}

export function deleteBlock(editor: Editor, block: BlockAt): void {
  const tr = editor.state.tr.delete(block.pos, block.pos + block.node.nodeSize);
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}

/** Esc 블록 선택 모드: 지금 블록을 노드 선택으로 */
export function selectBlock(editor: Editor, block: BlockAt | null = currentBlock(editor)): boolean {
  if (!block) return false;
  const tr = editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, block.pos));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 블록 선택 모드에서 ↑↓: 형제 블록으로 */
export function selectSibling(editor: Editor, dir: -1 | 1): boolean {
  const sel = editor.state.selection;
  if (!(sel instanceof NodeSelection)) return false;
  const $pos = sel.$from;
  const i = $pos.index() + dir;
  if (i < 0 || i >= $pos.parent.childCount) return true;
  const pos = dir === -1 ? sel.from - $pos.parent.child(i).nodeSize : sel.to;
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)).scrollIntoView(),
  );
  return true;
}

export function blockIdOf(node: PMNode): string | null {
  const id = node.attrs.blockId;
  return typeof id === 'string' ? id : null;
}
