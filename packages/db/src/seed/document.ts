import { createHash, randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { extractTextContent, YDOC_FIELDS, type MinimalDoc } from '@libro/shared';

// 시드 본문 만들기. db는 @libro/editor를 import하지 않으므로(07 §2) editor 스키마의 부분집합인
// 최소 노드(paragraph, heading, text)를 y-prosemirror와 같은 표현으로 직접 만든다:
// fragment `default`(YDOC_FIELDS.content), 노드 = Y.XmlElement(nodeName, attrs), 텍스트 = Y.XmlText.
// 서버의 `pnpm --filter @libro/server docs:normalize`가 editor로 정화·재생성해 파생 테이블까지 맞춘다.

export interface BuiltDocument {
  ydocState: Uint8Array;
  contentJson: MinimalDoc;
  textContent: string;
  contentHash: string;
  byteSize: number;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 블록 ID: ULID 문자열 (04 §5.1) */
export function ulid(now = Date.now()): string {
  let t = now;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[rnd[i]! % 32];
  return time + rand;
}

/** ProseMirror JSON(최소 노드) + 제목 → Yjs 상태(`prosemirror` XmlFragment, `title` Y.Text) */
export function buildSeedDocument(doc: MinimalDoc, title: string): BuiltDocument {
  const withIds: MinimalDoc = {
    type: 'doc',
    content: doc.content.map((b) =>
      b.type === 'heading'
        ? { ...b, attrs: { ...b.attrs, blockId: b.attrs.blockId ?? ulid() } }
        : { ...b, attrs: { ...b.attrs, blockId: b.attrs?.blockId ?? ulid() } },
    ),
  };
  const ydoc = new Y.Doc();
  ydoc.transact(() => {
    ydoc.getText(YDOC_FIELDS.title).insert(0, title);
    const fragment = ydoc.getXmlFragment(YDOC_FIELDS.content);
    const elements = withIds.content.map((block) => {
      const el = new Y.XmlElement(block.type);
      for (const [k, v] of Object.entries(block.attrs ?? {}))
        if (v !== undefined) el.setAttribute(k, v as string);
      const text = (block.content ?? []).map((t) => t.text).join('');
      if (text) {
        const yt = new Y.XmlText();
        yt.insert(0, text);
        el.insert(0, [yt]);
      }
      return el;
    });
    fragment.insert(0, elements);
  });
  const ydocState = Y.encodeStateAsUpdate(ydoc);
  ydoc.destroy();
  return {
    ydocState,
    contentJson: withIds,
    textContent: extractTextContent(withIds),
    contentHash: createHash('sha256').update(JSON.stringify(withIds)).digest('hex'),
    byteSize: ydocState.byteLength,
  };
}
