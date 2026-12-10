import { describe, expect, it } from 'vitest';
import { YDOC_FIELDS } from '@libro/shared';
import * as Y from 'yjs';
import { getSchema } from './schema/schema.js';
import {
  decodeYDoc,
  encodeYDoc,
  jsonToYDoc,
  readTitle,
  replaceContent,
  setTitle,
  yDocToJson,
} from './ydoc.js';
import { FULL_DOC } from './fixtures.test-util.js';

const normalize = (json: unknown) => getSchema().nodeFromJSON(json).toJSON();

describe('JSON ↔ Y.Doc (04 §5.2)', () => {
  it('BLK-01 JSON → Y.Doc → JSON 왕복이 같다 (blockId·마크·속성 유지)', () => {
    const doc = jsonToYDoc(FULL_DOC, '주간 회의록');
    const back = yDocToJson(doc);
    expect(normalize(back)).toEqual(normalize(FULL_DOC));
    expect(readTitle(doc)).toBe('주간 회의록');
  });

  it('업데이트 바이너리로 저장했다가 다시 읽어도 같다 (ydoc_state)', () => {
    const doc = jsonToYDoc(FULL_DOC, '제목');
    const again = decodeYDoc(encodeYDoc(doc));
    expect(normalize(yDocToJson(again))).toEqual(normalize(FULL_DOC));
    expect(readTitle(again)).toBe('제목');
  });

  it('fragment 이름은 계약(@libro/shared YDOC_FIELDS) 그대로, 제목은 Y.Text title', () => {
    const doc = jsonToYDoc(FULL_DOC, 'T');
    expect(doc.getXmlFragment(YDOC_FIELDS.content).length).toBeGreaterThan(0);
    expect(doc.getText('title').toString()).toBe('T');
  });

  it('replace_content: 같은 Y.Doc의 내용을 바꾸고 다른 복제본에 업데이트로 전달된다', () => {
    const a = jsonToYDoc(FULL_DOC, '');
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    a.on('update', (u: Uint8Array) => Y.applyUpdate(b, u));
    const next = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '새 내용' }] }],
    };
    replaceContent(a, next, 'actor-1');
    setTitle(a, '새 제목');
    expect(normalize(yDocToJson(b))).toEqual(normalize(next));
    expect(readTitle(b)).toBe('새 제목');
  });
});
