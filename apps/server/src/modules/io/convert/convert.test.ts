import { describe, expect, it } from 'vitest';
import { safeEntryPath } from '../zip.js';
import { transformConfluence } from '../import-confluence.js';
import { htmlToDoc, parseHtmlDocument } from './html-import.js';
import { markdownToDoc, stripFrontMatter } from './markdown-import.js';
import { renderPrintHtml } from './render-print.js';

const types = (d: { content?: Array<{ type?: string }> }) => (d.content ?? []).map((n) => n.type);
const FILE = '0193a8f0-0000-7000-8000-000000000001';

describe('IO-01 Markdown → 블록', () => {
  it('IO-01 CommonMark + GFM: 제목·표·할 일·취소선·코드, 프런트매터는 버린다', () => {
    const fm = stripFrontMatter('---\ntitle: "회의록"\ntags: [a]\n---\n# 본문\n');
    expect(fm.title).toBe('회의록');
    expect(fm.body).toBe('# 본문\n');
    const { doc } = markdownToDoc(
      [
        '## 소제목',
        '',
        '| 이름 | 값 |',
        '| --- | --- |',
        '| a | ~~b~~ |',
        '',
        '- [ ] 할 일',
        '- [x] 끝남',
        '',
        '```ts',
        'const a = 1;',
        '```',
        '',
        '#### 깊은 제목',
      ].join('\n'),
    );
    expect(types(doc)).toEqual(['heading', 'table', 'taskList', 'codeBlock', 'heading']);
    const task = doc.content![2]!;
    expect(task.content!.map((i) => i.attrs?.checked)).toEqual([false, true]);
    expect(JSON.stringify(doc.content![1])).toContain('"strike"');
    expect(doc.content![4]!.attrs?.level).toBe(3);
    // 모든 블록에 blockId
    expect(doc.content!.every((n) => typeof n.attrs?.blockId === 'string')).toBe(true);
  });

  it('IO-06 원시 HTML·스크립트·위험 URL은 남지 않는다', () => {
    const { doc } = markdownToDoc(
      '<script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=alert(1)>',
    );
    // 원시 HTML은 받지 않는다: 글자로만 남고 링크·이미지·스크립트 노드가 되지 않는다
    const s = JSON.stringify(doc);
    expect(types(doc)).toEqual(['paragraph', 'paragraph']);
    expect(s).not.toContain('"link"');
    expect(s).not.toContain('"image"');
    const h = htmlToDoc(
      '<p onclick="x()">a<a href="javascript:alert(1)">b</a></p><script>bad()</script><iframe src="https://e"></iframe>',
    );
    expect(JSON.stringify(h.doc)).not.toMatch(/onclick|javascript|bad\(\)|iframe/);
  });

  it('IO-01 이미지·링크 훅: 업로드한 파일은 이미지 블록, 페이지 링크는 /p/<id>', () => {
    const page = '0193a8f0-0000-7000-8000-0000000000aa';
    const { doc } = markdownToDoc('![그림](a.png)\n\n[다른 문서](b.md)', {
      image: (src) => (src === 'a.png' ? { fileId: FILE } : null),
      link: (href) => (href === 'b.md' ? { href: `/p/${page}` } : null),
    });
    expect(doc.content![0]).toMatchObject({ type: 'image', attrs: { fileId: FILE } });
    expect(JSON.stringify(doc)).toContain(`/p/${page}`);
  });
});

describe('IO-03 Confluence 매크로', () => {
  it('IO-03 정보·주의 패널 → 콜아웃, 코드 → 코드, 목차 → 목차, 나머지는 텍스트 + 보고', () => {
    let unknown: string[] = [];
    const { doc } = htmlToDoc(
      `<div class="confluence-information-macro confluence-information-macro-information"><div class="confluence-information-macro-body"><p>알림</p></div></div>
       <div class="confluence-information-macro confluence-information-macro-note"><div class="confluence-information-macro-body"><p>주의</p></div></div>
       <div class="code panel pdl"><div class="codeContent panelContent pdl"><pre class="syntaxhighlighter-pre" data-syntaxhighlighter-params="brush: java; gutter: false">int a = 1;</pre></div></div>
       <div class="toc-macro rbtoc1"><ul><li>x</li></ul></div>
       <div class="status-macro" data-macro-name="status"><p>진행 중</p></div>`,
      { transform: (root, d) => (unknown = transformConfluence(root, d)) },
    );
    expect(types(doc)).toEqual(['callout', 'callout', 'codeBlock', 'toc', 'paragraph']);
    expect(doc.content![0]!.attrs?.icon).toBe('ℹ️');
    expect(doc.content![1]!.attrs?.icon).toBe('⚠️');
    expect(doc.content![2]!.attrs?.language).toBe('java');
    expect(unknown).toEqual(['status']);
  });
});

describe('IO-05 인쇄 HTML', () => {
  it('IO-05 토글은 펼침, 이미지는 data URL, 볼 수 없는 페이지 제목은 숨김', () => {
    const hidden = '0193a8f0-0000-7000-8000-0000000000bb';
    const html = renderPrintHtml(
      {
        type: 'doc',
        content: [
          {
            type: 'details',
            content: [
              { type: 'detailsSummary', content: [{ type: 'text', text: '요약' }] },
              {
                type: 'detailsContent',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '숨은 내용' }] }],
              },
            ],
          },
          { type: 'image', attrs: { fileId: FILE, alt: '그림' } },
          { type: 'pageRef', attrs: { pageId: hidden, kind: 'link' } },
        ],
      },
      { imageSrc: () => 'data:image/png;base64,AAAA', pageTitle: () => null },
    );
    const d = parseHtmlDocument(html);
    expect(d.querySelector('[data-type="details"]')!.classList.contains('is-open')).toBe(true);
    expect(d.body.textContent).toContain('숨은 내용');
    expect(d.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(d.querySelector('[data-type="page-ref"]')!.textContent).toContain(
      '접근할 수 없는 페이지',
    );
  });
});

describe('IO-01 zip slip', () => {
  it('IO-01 바깥 경로·절대 경로·역슬래시는 거부, 나머지는 정규화', () => {
    for (const bad of ['../x.md', 'a/../../x.md', '/etc/passwd', 'C:/x', 'a\\..\\x', '..'])
      expect(safeEntryPath(bad), bad).toBeNull();
    expect(safeEntryPath('./a/b/c.md')).toBe('a/b/c.md');
    expect(safeEntryPath('문서/회의.md')).toBe('문서/회의.md');
  });
});

describe('M5 보안', () => {
  it('H-1 원본 HTML의 스키마 마커(data-type·data-file-id 등)로 파일·페이지·사람 노드를 만들 수 없다', () => {
    const forged = '0193a8f0-0000-7000-8000-00000000dead';
    const { doc } = htmlToDoc(
      `<figure data-type="image" data-file-id="${forged}"></figure>
       <div data-type="file" data-file-id="${forged}" data-name="x.pdf"></div>
       <span data-type="mention" data-kind="user" data-user-id="${forged}">@누구</span>
       <div data-type="page-ref" data-page-id="${forged}"></div>
       <p><img src="ok.png" alt="정상"></p>`,
      { image: () => ({ fileId: FILE }) },
    );
    const s = JSON.stringify(doc);
    expect(s).not.toContain(forged);
    expect(s).toContain(FILE);
  });

  it('M-1 정규식 폭주 없음: 80KB 악성 입력이 100ms 안에', async () => {
    const { leadingHeading } = await import('./markdown-import.js');
    const { inspectDocx } = await import('../import-docx.js');
    const t0 = performance.now();
    const h = leadingHeading(`# a${' '.repeat(80_000)}b`);
    expect(h.title).toBe(`a${' '.repeat(80_000)}b`);
    leadingHeading(`# ${'#'.repeat(80_000)}x`);
    leadingHeading(`#${' \t'.repeat(40_000)}`);
    const evil = new Map<string, Buffer>([
      ['word/document.xml', Buffer.from('<v:shape '.repeat(9_000))],
      ['word/header1.xml', Buffer.from('<w:t>'.repeat(4_000) + ' '.repeat(60_000))],
      ['word/footnotes.xml', Buffer.from('<w:footnote '.repeat(7_000))],
    ]);
    inspectDocx(evil as never);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('M5 보안 M-1 변환 스레드', () => {
  it('M-1 변환은 worker_threads에서 돌고, 시간을 넘기면 IO_TIMEOUT 후 다음 작업은 새 스레드로', async () => {
    const { ConvertPool } = await import('./convert-pool.js');
    const pool = new ConvertPool();
    try {
      const html = await pool.run('mdHtml', ['# 제목\n\n- [ ] 할 일'], 20_000);
      const r = await pool.run('toDoc', [html, 'markdown', { images: [], links: [] }], 20_000);
      expect(r.doc.content?.map((n) => n.type)).toEqual(['heading', 'taskList']);
      // 이벤트 루프는 막히지 않는다: 큰 변환 중에도 타이머가 돈다
      const big = `<p>${'가나다 '.repeat(200_000)}</p>`;
      let ticks = 0;
      const t = setInterval(() => ticks++, 5);
      await expect(
        pool.run('toDoc', [big, 'plain', { images: [], links: [] }], 30),
      ).rejects.toMatchObject({
        code: 'IO_TIMEOUT',
      });
      clearInterval(t);
      expect(ticks).toBeGreaterThan(0);
      const again = await pool.run('mdHtml', ['다시'], 20_000);
      expect(again).toContain('다시');
    } finally {
      await pool.close();
    }
  }, 60_000);
});

describe('IO-05 내보낸 사람의 언어', () => {
  it('IO-05 정적 렌더·PDF 틀이 내보낸 사람의 언어(인라인 DB 자리 표시·html lang·바닥글 제품 이름)', async () => {
    const { renderPrintHtml } = await import('./render-print.js');
    const { buildPdfDocument } = await import('../pdf-document.js');
    const doc = {
      type: 'doc',
      content: [{ type: 'databaseView', attrs: { databaseId: FILE, viewId: null } }],
    };
    expect(renderPrintHtml(doc, { lang: 'en' })).toContain('Database');
    expect(renderPrintHtml(doc, {})).toContain('데이터베이스');
    const opts = {
      title: 'T',
      paper: 'A4' as const,
      orientation: 'portrait' as const,
      exportedBy: 'Kim',
      exportedAt: new Date('2026-12-10T00:00:00Z'),
    };
    const en = buildPdfDocument([{ title: 'T', html: '<div class="libro-doc"></div>' }], {
      ...opts,
      lang: 'en',
    });
    expect(en).toContain('<html lang="en"');
    expect(en).toContain('SAE-A Libro · Kim');
    const ko = buildPdfDocument([{ title: 'T', html: '<div class="libro-doc"></div>' }], opts);
    expect(ko).toContain('<html lang="ko"');
    expect(ko).toContain('세아리브로 · Kim');
  });
});

describe('IO-05 바닥글 시각', () => {
  it('IO-05 · UX-02 내보낸 사람의 프로필 시간대·언어 형식 (잘못된 시간대는 Asia/Seoul)', async () => {
    const { exportStamp, buildPdfDocument } = await import('../pdf-document.js');
    const at = new Date('2026-12-10T05:30:00Z');
    const ko = exportStamp(at, 'Asia/Seoul', 'ko');
    expect(ko).toContain('2026');
    expect(ko).toMatch(/오후 2:30/);
    const en = exportStamp(at, 'America/New_York', 'en');
    expect(en).toMatch(/Dec 10, 2026/);
    expect(en).toMatch(/12:30\s?AM/);
    expect(en).toMatch(/EST/);
    expect(exportStamp(at, 'Not/AZone', 'ko')).toBe(exportStamp(at, 'Asia/Seoul', 'ko'));
    const html = buildPdfDocument([{ title: 'T', html: '<div class="libro-doc"></div>' }], {
      title: 'T',
      paper: 'A4',
      orientation: 'portrait',
      exportedBy: 'Kim',
      exportedAt: at,
      lang: 'en',
      timeZone: 'Europe/London',
    });
    expect(html).toContain('5:30');
  });
});
