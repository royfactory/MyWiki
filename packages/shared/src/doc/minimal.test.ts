import { describe, expect, it } from 'vitest';
import { extractTextContent, textContentToBody } from './minimal.js';
import { parseCollabDocumentName } from '../collab.js';

describe('SRCH-04 텍스트 추출(최소 노드)', () => {
  it('SRCH-04 블록마다 구분자와 blockId를 붙이고, body_text는 구분자를 뺀다', () => {
    const t = extractTextContent({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, blockId: 'B1' },
          content: [{ type: 'text', text: '제목' }],
        },
        { type: 'paragraph', attrs: { blockId: 'B2' }, content: [{ type: 'text', text: '본문' }] },
      ],
    });
    expect(t).toBe('제목\u001FB1\n본문\u001FB2\n');
    expect(textContentToBody(t)).toBe('제목\n본문');
  });
  it('COL-01 문서 이름은 page:<uuid>만 받는다', () => {
    expect(parseCollabDocumentName('page:0193a1b2-0000-7000-8000-000000000001')).toBe(
      '0193a1b2-0000-7000-8000-000000000001',
    );
    expect(parseCollabDocumentName('page:../x')).toBeNull();
    expect(parseCollabDocumentName('other')).toBeNull();
  });
});
