import { YDOC_FIELDS, PROVISIONAL } from '@libro/shared';
import * as Y from 'yjs';
import type { MentionActorOf } from './persistence.js';

// M2 보안 M-2·M-3·L-5: 문서 안 멘션 노드(Y.XmlElement 'mention') 처리

const PAGE_ROOT = '__page__';

type Found = { el: Y.XmlElement; blockId: string };

function mentions(doc: Y.Doc): Found[] {
  const out: Found[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement, blockId: string | null) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const own = child.getAttribute('blockId');
      const bid = typeof own === 'string' && own ? own : blockId;
      if (child.nodeName === 'mention') out.push({ el: child, blockId: bid ?? PAGE_ROOT });
      else walk(child, bid);
    }
  };
  walk(doc.getXmlFragment(YDOC_FIELDS.content), null);
  return out;
}

/**
 * 페이지 멘션 label은 비우고(제목은 받는 사람 권한으로 따로 푼다), 사람 멘션 label은 워크스페이스 멤버의 실제 이름으로.
 * 바뀐 것이 있을 때만 한 트랜잭션으로 Y.Doc에 쓴다 (모든 클라이언트에 퍼진다). 바꾼 수
 */
export async function scrubMentionLabels(
  doc: Y.Doc,
  loadNames: (userIds: string[]) => Promise<Map<string, string>>,
): Promise<number> {
  const found = mentions(doc);
  if (!found.length) return 0;
  const userIds = [
    ...new Set(
      found
        .filter((f) => f.el.getAttribute('kind') === 'user')
        .map((f) => String(f.el.getAttribute('id') ?? '').toLowerCase())
        .filter((id) => /^[0-9a-f-]{36}$/.test(id)),
    ),
  ];
  const names = userIds.length ? await loadNames(userIds) : new Map<string, string>();
  const changes: Array<[Y.XmlElement, string]> = [];
  for (const { el } of found) {
    const kind = el.getAttribute('kind');
    const label = el.getAttribute('label');
    const want =
      kind === 'page'
        ? ''
        : kind === 'user'
          ? (names.get(String(el.getAttribute('id') ?? '').toLowerCase()) ?? '')
          : null;
    if (want !== null && (label ?? '') !== want) changes.push([el, want]);
  }
  if (changes.length)
    doc.transact(() => {
      for (const [el, v] of changes) el.setAttribute('label', v);
    }, 'libro-scrub');
  return changes.length;
}

/**
 * 사람 멘션 (userId, blockId) → 그 멘션 노드를 만든 Yjs clientID의 사용자. 모르는 clientID면 undefined,
 * clientID를 여러 사람이 썼거나 같은 키의 멘션을 서로 다른 사람이 넣었으면 null
 */
export function mentionActors(doc: Y.Doc, owners: Map<number, string | null>): MentionActorOf {
  const byKey = new Map<string, string | null | undefined>();
  for (const { el, blockId } of mentions(doc)) {
    if (el.getAttribute('kind') !== 'user') continue;
    const userId = String(el.getAttribute('id') ?? '').toLowerCase();
    const item = (el as unknown as { _item?: { id: { client: number } } | null })._item;
    const who = item ? owners.get(item.id.client) : undefined;
    const key = `${userId}\0${blockId}`;
    if (!byKey.has(key)) byKey.set(key, who);
    else if (byKey.get(key) !== who) byKey.set(key, null);
  }
  return (userId, blockId) => byKey.get(`${userId.toLowerCase()}\0${blockId}`);
}

/** QA B7: 표 상한 (열 50 × 행 500, D-BLK 잠정) */
export const TABLE_MAX_ROWS = PROVISIONAL.tableMaxRows; // D-BLK01
export const TABLE_MAX_COLS = PROVISIONAL.tableMaxCols; // D-BLK01

/** Y.Doc 안 표의 넘친 행·셀을 지운다 (모든 클라이언트에 퍼진다). 지운 행·셀 수 */
export function enforceTableLimits(doc: Y.Doc): { rows: number; cells: number } {
  const cut: Array<[Y.XmlElement, number, number]> = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'table') {
        const rows = child.toArray().filter((x): x is Y.XmlElement => x instanceof Y.XmlElement);
        if (child.length > TABLE_MAX_ROWS)
          cut.push([child, TABLE_MAX_ROWS, child.length - TABLE_MAX_ROWS]);
        for (const r of rows.slice(0, TABLE_MAX_ROWS))
          if (r.length > TABLE_MAX_COLS) cut.push([r, TABLE_MAX_COLS, r.length - TABLE_MAX_COLS]);
        continue;
      }
      walk(child);
    }
  };
  walk(doc.getXmlFragment(YDOC_FIELDS.content));
  let rows = 0;
  let cells = 0;
  if (cut.length)
    doc.transact(() => {
      for (const [el, from, n] of cut) {
        el.delete(from, n);
        if (el.nodeName === 'table') rows += n;
        else cells += n;
      }
    }, 'libro-scrub');
  return { rows, cells };
}
