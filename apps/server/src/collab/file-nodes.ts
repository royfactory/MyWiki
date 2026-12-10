import type { JSONContent } from '@libro/editor';
import { YDOC_FIELDS } from '@libro/shared';
import * as Y from 'yjs';

// M3·M4 보안(높음 1): 첨부 노드(image·file의 fileId) 거르기. 허용되지 않은 파일 노드는 본문에서 지운다
// (첨부 행만 빼고 노드를 남기면 다음에 다른 경로로 다시 연결될 수 있다)

const FILE_NODES = new Set(['image', 'file']);

/** Y.Doc 본문에서 fileId가 rejected인 image·file 노드를 지운다. 지운 수 */
export function removeFileNodes(
  doc: Y.Doc,
  rejected: ReadonlySet<string>,
  origin?: unknown,
): number {
  if (!rejected.size) return 0;
  let removed = 0;
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    const children = parent.toArray();
    for (let i = children.length - 1; i >= 0; i--) {
      const c = children[i];
      if (!(c instanceof Y.XmlElement)) continue;
      const id = c.getAttribute('fileId');
      if (FILE_NODES.has(c.nodeName) && typeof id === 'string' && rejected.has(id.toLowerCase())) {
        parent.delete(i, 1);
        removed++;
      } else walk(c);
    }
  };
  doc.transact(() => walk(doc.getXmlFragment(YDOC_FIELDS.content)), origin);
  return removed;
}

/** JSON 본문의 fileId 목록 */
export function fileIdsOf(json: JSONContent | null | undefined): string[] {
  const out = new Set<string>();
  const walk = (n: JSONContent) => {
    const id = n.attrs?.fileId;
    if (n.type && FILE_NODES.has(n.type) && typeof id === 'string') out.add(id.toLowerCase());
    n.content?.forEach(walk);
  };
  if (json) walk(json);
  return [...out];
}

/** JSON 본문에서 allowed에 없는 파일 노드를 뺀다 (빈 블록 컨테이너는 그대로) */
export function stripFileNodes(json: JSONContent, allowed: ReadonlySet<string>): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    if (!n.content) return n;
    const content = n.content
      .filter((c) => {
        const id = c.attrs?.fileId;
        return !(
          c.type &&
          FILE_NODES.has(c.type) &&
          typeof id === 'string' &&
          !allowed.has(id.toLowerCase())
        );
      })
      .map(walk);
    return { ...n, content };
  };
  const out = walk(json);
  if (out.type === 'doc' && !out.content?.length) out.content = [{ type: 'paragraph' }];
  return out;
}
