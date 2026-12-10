import { describe, expect, it } from 'vitest';
import { bookmarkDomain, extract, renderStaticHtml, sanitize, toMarkdown } from './index.js';
import { FULL_DOC, ID, PAGE } from './fixtures.test-util.js';

const doc = (...content: unknown[]) => ({ type: 'doc', content }) as never;

describe('BLK-07 북마크 카드', () => {
  it('BLK-07 도메인만 보여 준다 (www. 제외, 외부 요청 없음)', () => {
    expect(bookmarkDomain('https://www.sae-a.com/ko/about')).toBe('sae-a.com');
    expect(bookmarkDomain('not a url')).toBe('');
  });

  it('BLK-07 sanitize: http/https만, 내부 경로·javascript:는 블록째 버린다', () => {
    for (const url of ['javascript:alert(1)', '/p/x', 'mailto:a@b.c', 'data:text/html,x']) {
      const r = sanitize(doc({ type: 'bookmark', attrs: { url } }, { type: 'paragraph' }));
      expect(
        r.doc.content!.map((n) => n.type),
        url,
      ).toEqual(['paragraph']);
    }
    const ok = sanitize(
      doc({ type: 'bookmark', attrs: { url: 'https://sae-a.com', title: '<x>' } }),
    );
    expect(ok.doc.content![0]).toMatchObject({
      type: 'bookmark',
      attrs: { url: 'https://sae-a.com' },
    });
    expect(ok.removed).toContain('attr:bookmark.title');
  });

  it('BLK-07 extract: URL을 검색 텍스트로', () => {
    expect(extract(FULL_DOC).text).toContain(`https://www.sae-a.com/ko/about?a=1\u001F${ID.bm}\n`);
  });

  it('IO-04 Markdown: [제목](url) 한 줄', () => {
    expect(toMarkdown(doc({ type: 'bookmark', attrs: { url: 'https://www.sae-a.com/a b' } }))).toBe(
      '[sae-a.com](https://www.sae-a.com/a%20b)\n',
    );
  });

  it('정적 렌더: 카드 마크업, 위험한 URL은 정화로 빠진다', () => {
    const html = renderStaticHtml(
      doc(
        { type: 'bookmark', attrs: { url: 'https://sae-a.com/x' } },
        { type: 'bookmark', attrs: { url: 'javascript:alert(1)' } },
      ),
    );
    expect(html).toContain('data-type="bookmark"');
    expect(html).toContain('href="https://sae-a.com/x"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).not.toContain('javascript:');
  });
});

describe('IO-04 Markdown 내보내기', () => {
  it('블록 전부를 Markdown으로', () => {
    const md = toMarkdown(FULL_DOC);
    expect(md).toContain('# 주간 회의');
    expect(md).toContain('**굵게**');
    expect(md).toContain('@김세아');
    expect(md).toContain(`[제품 매뉴얼](/p/${PAGE})`);
    expect(md).toContain('- 항목');
    expect(md).toContain('- [x] 할 일');
    expect(md).toContain('> 💡 콜아웃');
    expect(md).toContain('```ts\nconst a = 1;\nconst b = 2;\n```');
    expect(md).toContain('| 이름 | 부서 |\n| --- | --- |\n| 김세아 |  |');
    expect(md).toContain('![1층 도면](file:');
    expect(md).toContain('[TOC]');
    expect(md).toContain('[sae-a.com](https://www.sae-a.com/ko/about?a=1)');
  });
  it('Markdown 특수 문자는 이스케이프', () => {
    expect(
      toMarkdown(doc({ type: 'paragraph', content: [{ type: 'text', text: '*별* [괄호] <b>' }] })),
    ).toBe('\\*별\\* \\[괄호\\] \\<b\\>\n');
  });
});

describe('정적 렌더 (서버 PDF·내보내기)', () => {
  it('DOM 없이 node에서, 글자는 이스케이프', () => {
    expect(typeof document).toBe('undefined');
    const html = renderStaticHtml(
      doc({ type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }] }),
    );
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });
});
