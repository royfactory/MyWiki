import * as Y from 'yjs';

// 공동 편집 문서를 Node 클라이언트에서 직접 만든다(멘션·페이지 링크 등 서버 추출 확인용)
export type Inline =
  | string
  | { mention: { kind: 'user' | 'page' | 'date'; id?: string; date?: string; label?: string } };
export type Block =
  | { type: 'paragraph' | 'heading'; level?: number; parts: Inline[] }
  | { type: 'pageRef'; pageId: string; kind?: 'link' | 'subpage' };

const CROCK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 편집기와 같은 ULID 모양 blockId (서버는 없는 ID를 채우지 않으므로 Node 클라이언트가 붙인다) */
export function ulid(): string {
  let t = Date.now();
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCK[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let r = '';
  for (let i = 0; i < 16; i++) r += CROCK[Math.floor(Math.random() * 32)];
  return time + r;
}
function el(b: Block): Y.XmlElement {
  if (b.type === 'pageRef') {
    const e = new Y.XmlElement('pageRef');
    e.setAttribute('blockId', ulid());
    e.setAttribute('pageId', b.pageId);
    e.setAttribute('kind', b.kind ?? 'link');
    return e;
  }
  const e = new Y.XmlElement(b.type);
  e.setAttribute('blockId', ulid());
  if (b.type === 'heading') e.setAttribute('level', String(b.level ?? 1) as any);
  const kids: Array<Y.XmlText | Y.XmlElement> = [];
  for (const p of b.parts) {
    if (typeof p === 'string') kids.push(new Y.XmlText(p));
    else {
      const m = new Y.XmlElement('mention');
      for (const [k, v] of Object.entries(p.mention))
        if (v !== undefined) m.setAttribute(k, v as string);
      kids.push(m);
    }
  }
  e.insert(0, kids);
  return e;
}
export function appendBlocks(doc: Y.Doc, blocks: Block[]) {
  const frag = doc.getXmlFragment('default');
  doc.transact(() => frag.insert(frag.length, blocks.map(el)));
}
export function replaceBlocks(doc: Y.Doc, blocks: Block[]) {
  const frag = doc.getXmlFragment('default');
  doc.transact(() => {
    frag.delete(0, frag.length);
    frag.insert(0, blocks.map(el));
  });
}
export const cdoc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
