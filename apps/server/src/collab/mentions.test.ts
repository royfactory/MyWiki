import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { blankPageMentionLabels } from './document-processor.js';
import { mentionActors, scrubMentionLabels } from './mentions.js';

const U = '01a25e35-8b63-7990-8976-557f7772111b';
function docWith(doc: Y.Doc, attrs: Array<Record<string, string>>) {
  const frag = doc.getXmlFragment('default');
  const p = new Y.XmlElement('paragraph');
  p.setAttribute('blockId', 'B1');
  frag.insert(0, [p]);
  for (const a of attrs) {
    const m = new Y.XmlElement('mention');
    for (const [k, v] of Object.entries(a)) m.setAttribute(k, v);
    p.insert(p.length, [m]);
  }
  return p;
}

describe('M-2 L-5 멘션 label 정리', () => {
  it('M-2 페이지 멘션 label은 비우고 L-5 사람 멘션은 실제 이름 (모르는 사람은 빈 값)', async () => {
    const d = new Y.Doc();
    const p = docWith(d, [
      { kind: 'page', id: 'p1', label: '비밀 제목' },
      { kind: 'user', id: U, label: '가짜' },
      { kind: 'user', id: '01a25e35-0000-7000-8000-000000000000', label: '없는 사람' },
      { kind: 'date', date: '2026-12-10', label: '' },
    ]);
    expect(await scrubMentionLabels(d, async () => new Map([[U, '박민수']]))).toBe(3);
    expect(p.toArray().map((x) => (x as Y.XmlElement).getAttribute('label'))).toEqual([
      '',
      '박민수',
      '',
      '',
    ]);
    expect(await scrubMentionLabels(d, async () => new Map([[U, '박민수']]))).toBe(0);
  });
  it('M-2 JSON의 페이지 멘션 label을 비운다', () => {
    const j = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { kind: 'page', id: 'x', label: '비밀' } }],
        },
      ],
    };
    expect(JSON.stringify(blankPageMentionLabels(j))).not.toContain('비밀');
  });
});

describe('M-3 멘션 행위자', () => {
  it('M-3 멘션 노드를 만든 clientID의 사용자, 모르면 undefined, 여러 사람이면 null', () => {
    const d = new Y.Doc();
    docWith(d, [{ kind: 'user', id: U, label: '' }]);
    const owners = new Map<number, string | null>([[d.clientID, 'actor-a']]);
    expect(mentionActors(d, owners)(U, 'B1')).toBe('actor-a');
    expect(mentionActors(d, new Map())(U, 'B1')).toBeUndefined();
    expect(mentionActors(d, new Map([[d.clientID, null]]))(U, 'B1')).toBeNull();
  });
});
