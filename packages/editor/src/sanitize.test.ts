import { describe, expect, it } from 'vitest';
import { isAllowedHref, pageIdFromHref, sanitize } from './index.js';
import { getSchema } from './schema/schema.js';
import { FULL_DOC, ID, PAGE } from './fixtures.test-util.js';

const p = (content: unknown[], attrs: Record<string, unknown> = {}) => ({
  type: 'paragraph',
  attrs,
  content,
});
const doc = (...content: unknown[]) => ({ type: 'doc', content });

describe('sanitize (BLK-01, BLK-03, SEC)', () => {
  it('BLK-01 스키마에 맞는 문서는 바꾸지 않는다', () => {
    const r = sanitize(FULL_DOC);
    expect(r.changed).toBe(false);
    expect(r.doc).toEqual(getSchema().nodeFromJSON(FULL_DOC).toJSON());
  });

  it('BLK-01 모르는 노드는 벗기고 안의 텍스트는 살린다', () => {
    const r = sanitize(
      doc(
        { type: 'script', content: [p([{ type: 'text', text: '안쪽' }])] },
        { type: 'iframe', attrs: { src: 'x' } },
      ),
    );
    expect(r.changed).toBe(true);
    expect(r.removed).toEqual(expect.arrayContaining(['node:script', 'node:iframe']));
    expect(JSON.stringify(r.doc)).toContain('안쪽');
    expect(JSON.stringify(r.doc)).not.toContain('script');
  });

  it('BLK-01 모르는 속성·마크는 버린다', () => {
    const r = sanitize(
      doc(
        p([{ type: 'text', text: 'a', marks: [{ type: 'bold' }, { type: 'blink' }] }], {
          blockId: ID.p1,
          onclick: 'alert(1)',
        }),
      ),
    );
    expect(r.removed).toEqual(expect.arrayContaining(['attr:paragraph.onclick', 'mark:blink']));
    const para = r.doc.content![0]!;
    expect(para.attrs).not.toHaveProperty('onclick');
    expect(para.attrs!.blockId).toBe(ID.p1);
    expect(para.content![0]!.marks).toEqual([{ type: 'bold' }]);
  });

  it('BLK-03 링크 href 허용 목록: javascript:·data:는 링크를 지우고 글자는 남긴다', () => {
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,x',
      '//evil.com',
      'vbscript:x',
    ]) {
      const r = sanitize(
        doc(p([{ type: 'text', text: '클릭', marks: [{ type: 'link', attrs: { href } }] }])),
      );
      expect(r.changed, href).toBe(true);
      expect(r.doc.content![0]!.content![0]).toEqual({ type: 'text', text: '클릭' });
    }
    const ok = sanitize(
      doc(
        p([
          {
            type: 'text',
            text: 'x',
            marks: [
              {
                type: 'link',
                attrs: { href: 'https://sae-a.com', target: '_blank', rel: 'opener' },
              },
            ],
          },
        ]),
      ),
    );
    const mark = ok.doc.content![0]!.content![0]!.marks![0]!;
    expect(mark.attrs!.href).toBe('https://sae-a.com');
    expect(mark.attrs!.target).toBeNull();
    expect(mark.attrs!.rel).toBe('noopener noreferrer nofollow');
  });

  it('BLK-03 isAllowedHref: http·https·mailto·내부 경로', () => {
    expect(isAllowedHref('http://a.com')).toBe(true);
    expect(isAllowedHref('https://a.com/x?y#z')).toBe(true);
    expect(isAllowedHref('mailto:a@sae-a.com')).toBe(true);
    expect(isAllowedHref(`/p/${PAGE}#b-${ID.p1}`)).toBe(true);
    expect(isAllowedHref('#b-1')).toBe(true);
    expect(isAllowedHref('/\\evil.com')).toBe(false);
    expect(isAllowedHref('ftp://a.com')).toBe(false);
    expect(isAllowedHref('file:///etc/passwd')).toBe(false);
  });

  it('색은 이름만, 임의 CSS 값은 버린다', () => {
    const r = sanitize(
      doc(
        p(
          [
            {
              type: 'text',
              text: 'a',
              marks: [{ type: 'textStyle', attrs: { color: 'url(javascript:1)' } }],
            },
            {
              type: 'text',
              text: 'b',
              marks: [{ type: 'highlight', attrs: { color: '#ff0000' } }],
            },
          ],
          { blockColor: 'expression(1)' },
        ),
      ),
    );
    expect(r.removed).toEqual(
      expect.arrayContaining([
        'mark:textStyle.color',
        'mark:highlight.color',
        'attr:paragraph.blockColor',
      ]),
    );
    expect(JSON.stringify(r.doc)).not.toMatch(/javascript|#ff0000|expression/);
  });

  it('필수 속성이 틀린 블록(pageRef·image·file)은 통째로 버린다', () => {
    const r = sanitize(
      doc(
        { type: 'pageRef', attrs: { pageId: '../../etc', kind: 'subpage' } },
        { type: 'image', attrs: { fileId: 'https://evil.com/x.png' } },
        { type: 'file', attrs: {} },
        p([{ type: 'text', text: '남김' }]),
      ),
    );
    expect(r.doc.content!.map((n) => n.type)).toEqual(['paragraph']);
  });

  it('잘못된 blockId·제목 단계는 고친다', () => {
    const r = sanitize(
      doc({
        type: 'heading',
        attrs: { level: 6, blockId: '<script>' },
        content: [{ type: 'text', text: 'h' }],
      }),
    );
    const h = r.doc.content![0]!;
    expect(h.attrs!.level).toBe(1);
    expect(h.attrs!.blockId).toBeNull();
  });

  it('구조가 틀리면 맞춘다: 블록 자리의 글자는 문단으로, 표 안의 이상한 노드는 뺀다', () => {
    const r = sanitize(
      doc(
        { type: 'text', text: '맨 글자' },
        {
          type: 'table',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '표 밖' }] }],
        },
      ),
    );
    expect(r.changed).toBe(true);
    const node = getSchema().nodeFromJSON(r.doc);
    expect(() => node.check()).not.toThrow();
    expect(r.doc.content![0]).toMatchObject({
      type: 'paragraph',
      content: [{ type: 'text', text: '맨 글자' }],
    });
  });

  it('문서가 아니면 빈 문서', () => {
    for (const bad of [null, 'x', { type: 'paragraph' }, { type: 'doc', content: 'x' }]) {
      const r = sanitize(bad);
      expect(() => getSchema().nodeFromJSON(r.doc).check()).not.toThrow();
      expect(r.doc.type).toBe('doc');
    }
  });

  it('지나치게 깊은 중첩은 자른다', () => {
    let node: Record<string, unknown> = p([{ type: 'text', text: 'deep' }]);
    for (let i = 0; i < 200; i++) node = { type: 'blockquote', content: [node] };
    const r = sanitize(doc(node));
    expect(() => getSchema().nodeFromJSON(r.doc).check()).not.toThrow();
    expect(r.removed).toContain('node:too-deep');
  });

  it('pageIdFromHref: 내부 링크만 (절대 URL은 허용 origin일 때만)', () => {
    expect(pageIdFromHref(`/p/${PAGE}`)).toBe(PAGE);
    expect(pageIdFromHref(`/code/ports/5280/p/${PAGE}#b-x`)).toBe(PAGE);
    expect(pageIdFromHref(`https://evil.com/p/${PAGE}`)).toBeNull();
    expect(pageIdFromHref(`https://libro.sae-a.com/p/${PAGE}`, ['https://libro.sae-a.com'])).toBe(
      PAGE,
    );
    expect(pageIdFromHref('/p/not-uuid')).toBeNull();
  });
});
