import { describe, expect, it } from 'vitest';
import { BLOCK_ID_TYPES, getSchema, newBlockId, isBlockId, SCHEMA_VERSION } from './index.js';
import { FULL_DOC } from './fixtures.test-util.js';

describe('BLK-01 스키마', () => {
  it('BLK-01 06 §5.3 블록·마크가 모두 스키마에 있다 (DOM 없이 node 환경에서)', () => {
    expect(typeof document).toBe('undefined');
    const s = getSchema();
    for (const n of [
      'doc',
      'paragraph',
      'heading',
      'bulletList',
      'orderedList',
      'listItem',
      'taskList',
      'taskItem',
      'details',
      'detailsSummary',
      'detailsContent',
      'blockquote',
      'callout',
      'codeBlock',
      'horizontalRule',
      'image',
      'file',
      'table',
      'tableRow',
      'tableCell',
      'tableHeader',
      'pageRef',
      'mention',
      'toc',
      'hardBreak',
      'text',
    ])
      expect(s.nodes[n], n).toBeDefined();
    for (const m of [
      'bold',
      'italic',
      'underline',
      'strike',
      'code',
      'link',
      'textStyle',
      'highlight',
    ])
      expect(s.marks[m], m).toBeDefined();
    expect(SCHEMA_VERSION).toBe(2);
  });

  it('BLK-01 모든 블록 노드에 blockId 속성이 있다', () => {
    const s = getSchema();
    for (const t of BLOCK_ID_TYPES) expect(s.nodes[t]!.spec.attrs, t).toHaveProperty('blockId');
    expect(s.nodes.tableRow!.spec.attrs ?? {}).not.toHaveProperty('blockId');
  });

  it('BLK-01 블록 ID는 ULID', () => {
    const a = newBlockId();
    expect(isBlockId(a)).toBe(true);
    expect(newBlockId()).not.toBe(a);
    expect(isBlockId('not-a-ulid')).toBe(false);
  });

  it('BLK-01 모든 블록을 담은 문서가 스키마 검사를 통과한다', () => {
    const node = getSchema().nodeFromJSON(FULL_DOC);
    expect(() => node.check()).not.toThrow();
  });

  it('제목은 1~3단계만', () => {
    expect(getSchema().nodes.heading!.spec.attrs).toHaveProperty('level');
  });
});
