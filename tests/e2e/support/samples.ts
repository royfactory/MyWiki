import { createRequire } from 'node:module';

// IO 가져오기 샘플을 테스트 안에서 직접 만든다(jszip·iconv-lite는 서버 의존성을 빌려 씀)
const req = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
const JSZip = req('jszip');
const iconv = createRequire(
  new URL(
    '../../../node_modules/.pnpm/iconv-lite@0.6.3/node_modules/iconv-lite/package.json',
    import.meta.url,
  ),
)('iconv-lite');

/** Windows "압축(ZIP) 폴더"처럼 파일 이름을 CP949로 넣은 Markdown zip (UTF-8 플래그 없음) */
export async function mdZipCp949(): Promise<Buffer> {
  const z = new JSZip();
  z.file(
    '회의록/주간회의.md',
    '---\ntitle: 프런트매터 제목\nauthor: x\n---\n# 본문 제목\n\n- [ ] 할 일\n- [x] 끝난 일\n\n| 열1 | 열2 |\n|---|---|\n| 가 | 나 |\n\n~~취소~~ [다른 문서](../안내.md) ![그림](img/점.png)\n',
  );
  z.file(
    '안내.md',
    '# 안내 문서\n\n<script>alert(1)</script><img src=x onerror=alert(2)> [위험](javascript:alert(3))\n',
  );
  z.file(
    '회의록/img/점.png',
    Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
        '1f15c4890000000d49444154789c636000000000020001e221bc330000000049454e44ae426082',
      'hex',
    ),
  );
  return z.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    encodeFileName: (n: string) => iconv.encode(n, 'cp949'),
  });
}

const docxXml = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`;
/** 제목·목록·표·굵게/기울임/밑줄·링크 + 각주 참조가 있는 최소 docx */
export async function docx(): Promise<Buffer> {
  const z = new JSZip();
  z.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>',
  );
  z.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  z.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://www.sae-a.com" TargetMode="External"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
  );
  z.file(
    'word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/></w:style></w:styles>',
  );
  z.file(
    'word/footnotes.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>각주 내용</w:t></w:r></w:p></w:footnote></w:footnotes>',
  );
  z.file(
    'word/document.xml',
    docxXml(
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>워드 제목</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>굵은글</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>기울인글</w:t></w:r><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>밑줄글</w:t></w:r><w:hyperlink r:id="rId3"><w:r><w:t>회사링크</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
        '<w:p><w:pPr><w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>목록 항목</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>표가</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>표나</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>',
    ),
  );
  return z.generateAsync({ type: 'nodebuffer' });
}

/** Confluence 스페이스 HTML 내보내기 모양 zip */
export async function confluenceZip(): Promise<Buffer> {
  const z = new JSZip();
  const page = (title: string, body: string) =>
    `<html><head><title>QA : ${title}</title></head><body><div id="main-header"><h1 id="title-heading"><span id="title-text">QA : ${title}</span></h1></div><div id="breadcrumb-section">경로</div><div id="main-content" class="wiki-content group">${body}</div><div id="footer">바닥</div></body></html>`;
  z.file(
    'QA/index.html',
    '<html><body><div class="pageSection"><h2>Available Pages:</h2><ul><li><a href="Home_1.html">홈</a><ul><li><a href="Child_2.html">하위 문서</a></li></ul></li></ul></div></body></html>',
  );
  z.file(
    'QA/Home_1.html',
    page(
      '홈',
      '<p>홈 본문 <a href="Child_2.html">하위로</a></p><div class="confluence-information-macro confluence-information-macro-information"><div class="confluence-information-macro-body"><p>정보 패널 내용</p></div></div><div class="confluence-information-macro confluence-information-macro-warning"><div class="confluence-information-macro-body"><p>주의 패널</p></div></div><div class="code panel pdl"><div class="codeContent panelContent pdl"><pre class="syntaxhighlighter-pre" data-syntaxhighlighter-params="brush: java; gutter: false">int x = 1;</pre></div></div><div class="toc-macro">목차</div><div class="jira-macro" data-macro-name="jira">JIRA-1</div><p><img src="attachments/1/그림.png"></p>',
    ),
  );
  z.file('QA/Child_2.html', page('하위 문서', '<p>하위 본문</p>'));
  z.file(
    'QA/attachments/1/그림.png',
    Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000000000020001e221bc330000000049454e44ae426082',
      'hex',
    ),
  );
  return z.generateAsync({ type: 'nodebuffer' });
}

export async function unzipNames(buf: Buffer): Promise<string[]> {
  const z = await JSZip.loadAsync(buf);
  return Object.keys(z.files);
}
export async function unzipText(buf: Buffer, name: string): Promise<string> {
  const z = await JSZip.loadAsync(buf);
  return z.file(name).async('string');
}
