import { describe, expect, it } from 'vitest';
import { BLOCK_SEPARATOR, extract, splitTextContent } from './index.js';
import { FILE1, FILE2, FULL_DOC, ID, PAGE, PAGE2, USER } from './fixtures.test-util.js';

describe('extract (04 §6.3 파생 추출)', () => {
  const r = extract(FULL_DOC);

  it('text_content: 블록마다 `글자\\u001F<blockId>\\n`', () => {
    const lines = r.text.split('\n').filter(Boolean);
    expect(lines[0]).toBe(`주간 회의${BLOCK_SEPARATOR}${ID.h1}`);
    expect(lines[1]).toBe(
      `굵게 와 빨강 형광 링크 @김세아 제품 매뉴얼 2026-12-10${BLOCK_SEPARATOR}${ID.p1}`,
    );
    expect(lines).toContain(`토글 제목${BLOCK_SEPARATOR}${ID.det}`);
    expect(lines).toContain(`숨은 내용${BLOCK_SEPARATOR}${ID.p5}`);
    expect(lines).toContain(`const a = 1; const b = 2;${BLOCK_SEPARATOR}${ID.code}`);
    expect(lines).toContain(`1층 도면${BLOCK_SEPARATOR}${ID.img}`);
    expect(lines).toContain(`견적서.xlsx${BLOCK_SEPARATOR}${ID.file}`);
    // 표 머리글 문단은 blockId가 없으면 표 blockId로
    expect(lines).toContain(`이름${BLOCK_SEPARATOR}${ID.tbl}`);
    expect(lines).toContain(`김세아${BLOCK_SEPARATOR}${ID.p6}`);
  });

  it('제목 목록 (page_headings)', () => {
    expect(r.headings).toEqual([{ blockId: ID.h1, level: 1, text: '주간 회의' }]);
  });

  it('LINK-04 페이지 링크: 멘션·하위 페이지·내부 href', () => {
    expect(r.pageLinks).toEqual(
      expect.arrayContaining([
        { pageId: PAGE2, blockId: ID.p1, via: 'href' },
        { pageId: PAGE, blockId: ID.p1, via: 'mention' },
        { pageId: PAGE, blockId: ID.ref, via: 'subpage' },
      ]),
    );
    expect(r.pageIds.sort()).toEqual([PAGE, PAGE2].sort());
  });

  it('LINK-01 사람 멘션', () => {
    expect(r.userMentions).toEqual([{ userId: USER, blockId: ID.p1 }]);
    expect(r.userIds).toEqual([USER]);
  });

  it('FILE 첨부 fileId', () => {
    expect(r.fileIds).toEqual([FILE1, FILE2]);
  });

  it('blockId 목록은 문서 순서', () => {
    expect(r.blockIds[0]).toBe(ID.h1);
    expect(r.blockIds).toContain(ID.toc);
    expect(new Set(r.blockIds).size).toBe(r.blockIds.length);
  });

  it('splitTextContent: body_text와 블록 오프셋', () => {
    const s = splitTextContent(`가나${BLOCK_SEPARATOR}A\n다라마${BLOCK_SEPARATOR}B\n`);
    expect(s.bodyText).toBe('가나\n다라마');
    expect(s.offsets).toEqual([0, 3]);
    expect(s.blockIds).toEqual(['A', 'B']);
    expect(s.bodyText.slice(s.offsets[1])).toBe('다라마');
  });

  it('블록 글자 안의 구분자·줄바꿈은 공백으로 바꿔 형식이 깨지지 않는다', () => {
    const t = extract({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: ID.p1 },
          content: [{ type: 'text', text: `a${BLOCK_SEPARATOR}b\nc` }],
        },
      ],
    }).text;
    expect(t).toBe(`a b c${BLOCK_SEPARATOR}${ID.p1}\n`);
  });
});
