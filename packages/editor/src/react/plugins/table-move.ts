import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type Command, type EditorState } from '@tiptap/pm/state';

/**
 * BLK-08 단순 표 행·열 이동 (03 §22 Ctrl/Cmd+Alt+↑↓←→, 블록 메뉴 "행 위로/아래로 · 열 왼쪽/오른쪽으로").
 * 병합 셀이 없는 단순 표만 다룬다(병합이 있으면 하지 않는다). 셀 내용·셀 속성(열 폭)·안쪽 blockId는 그대로 옮기고,
 * 셀 종류(머리글/일반)는 자리에 남긴다 — 머리글 행·열은 늘 첫 행·첫 열에 있다. 트랜잭션 하나 = 실행 취소 한 단계.
 */
export type TableMoveDir = 'up' | 'down' | 'left' | 'right';
/** 이동 안내 (a11y.table.*) */
export type TableAnnounceKind = 'rowUp' | 'rowDown' | 'colLeft' | 'colRight';
export const TABLE_MOVE_ANNOUNCE: Record<TableMoveDir, TableAnnounceKind> = {
  up: 'rowUp',
  down: 'rowDown',
  left: 'colLeft',
  right: 'colRight',
};

interface CellAt {
  tablePos: number;
  table: PMNode;
  row: number;
  col: number;
  /** 셀 시작에서 선택(head)까지의 거리 — 옮긴 뒤 같은 자리로 커서를 둔다 */
  offset: number;
}

const isCell = (n: PMNode) =>
  n.type.spec.tableRole === 'cell' || n.type.spec.tableRole === 'header_cell';

/** 선택이 있는 셀. `at`을 주면 그 위치(예: 블록 메뉴의 표 첫 셀) */
export function cellAtSelection(state: EditorState, at?: number): CellAt | null {
  const $pos = state.doc.resolve(at ?? state.selection.head);
  for (let d = $pos.depth; d > 0; d--) {
    const n = $pos.node(d);
    if (!isCell(n)) continue;
    const rowNode = $pos.node(d - 1);
    const table = $pos.node(d - 2);
    if (!rowNode || table?.type.spec.tableRole !== 'table') return null;
    const row = $pos.index(d - 2);
    const col = $pos.index(d - 1);
    return {
      tablePos: $pos.before(d - 2),
      table,
      row,
      col,
      offset: $pos.pos - $pos.start(d),
    };
  }
  return null;
}

const simple = (table: PMNode) => {
  let ok = true;
  let width = -1;
  table.forEach((row) => {
    if (width === -1) width = row.childCount;
    if (row.childCount !== width) ok = false;
    row.forEach((cell) => {
      if ((cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1) ok = false;
    });
  });
  return ok && width > 0;
};

/** 이동할 수 있는가 (메뉴 항목 비활성·키 처리 여부) */
export function canMoveTable(state: EditorState, dir: TableMoveDir, at?: number): boolean {
  const c = cellAtSelection(state, at);
  if (!c || !simple(c.table)) return false;
  const rows = c.table.childCount;
  const cols = c.table.firstChild!.childCount;
  if (dir === 'up') return c.row > 0;
  if (dir === 'down') return c.row < rows - 1;
  if (dir === 'left') return c.col > 0;
  return c.col < cols - 1;
}

/** 행·열 맞바꾸기. 셀 종류는 자리(r,c)의 원래 종류를 쓴다 */
export function moveTableCommand(dir: TableMoveDir, at?: number): Command {
  return (state, dispatch) => {
    if (!canMoveTable(state, dir, at)) return false;
    const c = cellAtSelection(state, at)!;
    if (!dispatch) return true;
    const vertical = dir === 'up' || dir === 'down';
    const step = dir === 'up' || dir === 'left' ? -1 : 1;
    const grid: PMNode[][] = [];
    c.table.forEach((row) => {
      const cells: PMNode[] = [];
      row.forEach((cell) => cells.push(cell));
      grid.push(cells);
    });
    const a = vertical ? c.row : c.col;
    const b = a + step;
    const src = (r: number, col: number): PMNode => {
      if (vertical) return grid[r === a ? b : r === b ? a : r]![col]!;
      return grid[r]![col === a ? b : col === b ? a : col]!;
    };
    const rows: PMNode[] = [];
    c.table.forEach((row, _o, r) => {
      const cells: PMNode[] = [];
      row.forEach((place, _p, col) => {
        const from = src(r, col);
        cells.push(
          from.type === place.type ? from : place.type.create(from.attrs, from.content, from.marks),
        );
      });
      rows.push(row.type.create(row.attrs, cells, row.marks));
    });
    const tr = state.tr.replaceWith(c.tablePos + 1, c.tablePos + c.table.nodeSize - 1, rows);
    // 옮긴 셀(새 자리) 안 같은 위치로 커서
    const nr = vertical ? b : c.row;
    const nc = vertical ? c.col : b;
    const table = tr.doc.nodeAt(c.tablePos)!;
    let pos = c.tablePos + 1;
    for (let r = 0; r < nr; r++) pos += table.child(r).nodeSize;
    const rowNode = table.child(nr);
    pos += 1;
    for (let k = 0; k < nc; k++) pos += rowNode.child(k).nodeSize;
    const cell = rowNode.child(nc);
    const inside = Math.min(pos + 1 + c.offset, pos + cell.nodeSize - 1);
    tr.setSelection(TextSelection.near(tr.doc.resolve(inside)));
    dispatch(tr.scrollIntoView());
    return true;
  };
}
