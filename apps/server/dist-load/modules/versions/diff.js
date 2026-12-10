import DiffMatchPatch from 'diff-match-patch';
// VER-03 버전 비교: 최상위 블록을 blockId로 맞추고, 블록 안 글자는 diff-match-patch로
const textOf = (n) => n.type === 'text'
    ? (n.text ?? '')
    : n.type === 'hardBreak'
        ? '\n'
        : n.type === 'mention'
            ? `@${String(n.attrs?.label ?? '')}`
            : (n.content ?? [])
                .map(textOf)
                .join(n.type === 'listItem' || n.type === 'taskItem' ? '' : '');
const blockText = (n) => {
    if (!n.content?.length)
        return textOf(n);
    // 자식 블록이 있으면 줄로 나눈다
    const inlineOnly = n.content.every((c) => ['text', 'hardBreak', 'mention'].includes(c.type ?? ''));
    return inlineOnly ? textOf(n) : n.content.map(blockText).join('\n');
};
const idOf = (n) => typeof n.attrs?.blockId === 'string' ? n.attrs.blockId : null;
export function diffDocuments(older, newer) {
    const dmp = new DiffMatchPatch();
    const a = older.content ?? [];
    const b = newer.content ?? [];
    const aIds = new Map(a.map((n, i) => [idOf(n) ?? `#${i}`, n]));
    const bIds = new Set(b.map((n, i) => idOf(n) ?? `#${i}`));
    const out = [];
    const emitted = new Set();
    // 옛 순서에서 새 문서에 없는 블록은 그 자리에서 removed로 낸다
    const removedBefore = new Map();
    let pending = [];
    for (const [i, n] of a.entries()) {
        const k = idOf(n) ?? `#${i}`;
        if (!bIds.has(k))
            pending.push(n);
        else {
            removedBefore.set(k, pending);
            pending = [];
        }
    }
    for (const [i, n] of b.entries()) {
        const k = idOf(n) ?? `#${i}`;
        for (const r of removedBefore.get(k) ?? [])
            out.push({
                blockId: idOf(r),
                type: r.type ?? 'unknown',
                status: 'removed',
                ops: [{ op: 'delete', text: blockText(r) }],
            });
        const old = aIds.get(k);
        const after = blockText(n);
        if (!old)
            out.push({
                blockId: idOf(n),
                type: n.type ?? 'unknown',
                status: 'added',
                ops: [{ op: 'insert', text: after }],
            });
        else {
            const before = blockText(old);
            const d = dmp.diff_main(before, after);
            dmp.diff_cleanupSemantic(d);
            const ops = d.map(([op, text]) => ({
                op: op === 0 ? 'equal' : op === 1 ? 'insert' : 'delete',
                text,
            }));
            const same = before === after && old.type === n.type;
            out.push({
                blockId: idOf(n),
                type: n.type ?? 'unknown',
                status: same ? 'same' : 'changed',
                ops,
            });
        }
        emitted.add(k);
    }
    for (const r of pending)
        out.push({
            blockId: idOf(r),
            type: r.type ?? 'unknown',
            status: 'removed',
            ops: [{ op: 'delete', text: blockText(r) }],
        });
    return out;
}
//# sourceMappingURL=diff.js.map