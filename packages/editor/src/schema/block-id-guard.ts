import { combineTransactionSteps, Extension, getChangedRanges } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { isChangeOrigin } from '@tiptap/extension-collaboration';
import { newBlockId } from '../block-id.js';
import { BLOCK_ID_TYPES } from './constants.js';

const TYPES = new Set<string>(BLOCK_ID_TYPES);

/**
 * BLK-01 blockId 중복 막기. UniqueID 확장은 바뀐 범위 안에서만 중복을 보므로, 문서의 다른 곳에 이미 있는 ID를 가진
 * 블록이 들어오면(복제·명령으로 삽입) 바뀐 범위 쪽 블록에 새 ID를 준다. 이동(지우고 넣기)은 중복이 아니라 그대로 둔다.
 * 원격 변경(Yjs)은 보낸 쪽이 처리하므로 건드리지 않는다.
 */
export const BlockIdGuard = Extension.create({
  name: 'blockIdGuard',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('libroBlockIdGuard'),
        appendTransaction: (transactions, oldState, newState) => {
          if (!transactions.some((t) => t.docChanged)) return null;
          if (transactions.some((t) => isChangeOrigin(t))) return null;
          const transform = combineTransactionSteps(oldState.doc, [...transactions]);
          const ranges = getChangedRanges(transform).map((r) => r.newRange);
          if (!ranges.length) return null;
          const inChanged = (pos: number) => ranges.some((r) => pos >= r.from && pos <= r.to);
          const first = new Map<string, number>();
          const dupes: { pos: number; id: string }[] = [];
          newState.doc.descendants((node, pos) => {
            if (!TYPES.has(node.type.name)) return;
            const id = node.attrs.blockId as string | null;
            if (!id) return;
            const seen = first.get(id);
            if (seen === undefined) first.set(id, pos);
            else dupes.push({ pos: inChanged(pos) || !inChanged(seen) ? pos : seen, id });
          });
          if (!dupes.length) return null;
          const tr = newState.tr;
          for (const { pos } of dupes) {
            const node = tr.doc.nodeAt(pos);
            if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newBlockId() });
          }
          tr.setMeta('addToHistory', false);
          return tr;
        },
      }),
    ];
  },
});
