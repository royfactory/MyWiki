import type { ConvertProvider } from '@libro/providers';
import { uuidv7 } from 'uuidv7';
import { IoFailure } from './io-errors.js';
import { isRasterImage, type ImportSession } from './import-session.js';
import { isZip, readZip, type ZipFiles } from './zip.js';

// IO-02 Word 가져오기: mammoth(docx → HTML, 이미지 추출, ConvertProvider) → 정화 → 스키마 JSON.
// 제목 스타일·목록·표·굵게/기울임/밑줄·링크·이미지는 블록으로, 변환하지 못한 요소(도형·머리글·바닥글·각주)는 보고에 남긴다.

/**
 * M5 보안 M-1: 태그 시작을 찾고 속성 부분(다음 `>`까지, 최대 4KB)만 잘라 판단한다.
 * 정규식 lookahead·`[^>]*` 역추적 대신 한 번 훑기
 */
function tagsWhere(xml: string, start: RegExp, keep: (attrs: string) => boolean): number {
  let n = 0;
  for (const m of xml.matchAll(start)) {
    const from = m.index + m[0].length;
    const chunk = xml.slice(from, from + 4096);
    const end = chunk.indexOf('>');
    if (keep(end < 0 ? chunk : chunk.slice(0, end))) n++;
  }
  return n;
}

/** docx(zip) 구조에서 mammoth가 버리거나 바꾸는 요소를 센다 */
export function inspectDocx(
  files: ZipFiles,
): Array<{ code: 'docx_shape' | 'docx_header_footer' | 'docx_footnote'; detail: string }> {
  const out: Array<{
    code: 'docx_shape' | 'docx_header_footer' | 'docx_footnote';
    detail: string;
  }> = [];
  const text = (p: string) => files.get(p)?.toString('utf8') ?? '';
  const body = text('word/document.xml');
  const shapes =
    (body.match(/<wps:wsp\b/g)?.length ?? 0) +
    (body.match(/<wpg:wgp\b/g)?.length ?? 0) +
    tagsWhere(
      body,
      /<v:(?:shape|rect|oval|line|roundrect)\b/g,
      (a) => !a.includes('type="#_x0000_t75"'),
    ) +
    (body.match(/<c:chart\b/g)?.length ?? 0) +
    (body.match(/<w:txbxContent\b/g)?.length ?? 0);
  if (shapes) out.push({ code: 'docx_shape', detail: `도형·텍스트 상자·차트 ${shapes}개` });
  for (const p of files.keys()) {
    const m = /^word\/(header|footer)\d*\.xml$/.exec(p);
    // M5 보안 M-1: 길이를 제한한 한 번 훑기 (역추적 폭주 방지)
    if (
      m &&
      [...text(p).matchAll(/<w:t\b[^>]{0,2000}>([^<]{0,100000})/g)].some((x) => /\S/.test(x[1]!))
    )
      out.push({ code: 'docx_header_footer', detail: m[1] === 'header' ? '머리글' : '바닥글' });
  }
  for (const [p, label] of [
    ['word/footnotes.xml', '각주'],
    ['word/endnotes.xml', '미주'],
  ] as const) {
    const n = tagsWhere(
      text(p),
      /<w:(?:footnote|endnote)\b/g,
      (a) => !/w:type="(separator|continuationSeparator|continuationNotice)"/.test(a),
    );
    if (n) out.push({ code: 'docx_footnote', detail: `${label} ${n}개` });
  }
  return out;
}

export async function importDocx(
  s: ImportSession,
  _convert: ConvertProvider,
  name: string,
  data: Buffer,
  limits: { maxEntries: number; maxTotalBytes: number },
) {
  if (!isZip(data)) throw new IoFailure('IO_INVALID_FILE', 'docx 파일이 아닙니다');
  // L-3: 점검에 필요한 XML만 푼다 (본문·머리글·바닥글·각주). 나머지는 선언 크기로 zip bomb만 본다
  const parts = await readZip(data, limits, (p) =>
    /^word\/(document|footnotes|endnotes|(header|footer)\d*)\.xml$/.test(p),
  );
  if (!parts.has('word/document.xml'))
    throw new IoFailure('IO_INVALID_FILE', 'docx 본문이 없습니다');
  for (const w of inspectDocx(parts)) s.warn(w.code, w.detail);
  parts.clear();
  let r;
  try {
    // M-1: mammoth도 worker_threads에서 (같은 원본 버퍼를 한 번만 넘긴다)
    r = await s.convert('docxToHtml', data);
  } catch (err) {
    if (err instanceof IoFailure) throw err;
    throw new IoFailure('IO_INVALID_FILE', 'docx를 읽을 수 없습니다');
  }
  for (const m of r.warnings) s.warn('docx_other', m);
  const build = async () => {
    const refs = new Map<number, { fileId: string; raster: boolean }>();
    for (const [i, img] of r.images.entries()) {
      const ext = img.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin';
      const ref = await s.uploadFile(`${img.name}.${ext}`, img.data, img.mime);
      if (ref) refs.set(i, { fileId: ref.fileId, raster: isRasterImage(img.mime) });
    }
    const html = r.html;
    const refsFound = await s.convert('collectRefs', html, 'plain');
    const out = await s.convert('toDoc', html, 'plain', {
      images: refsFound.images.map((src) => {
        const m = /^libro-image:(\d+)$/.exec(src);
        const ref = m ? refs.get(Number(m[1])) : undefined;
        return [src, ref?.raster ? { fileId: ref.fileId } : null];
      }),
      // 각주 참조(#footnote-1)·책갈피 같은 문서 안 앵커는 링크를 벗긴다
      links: refsFound.links.map((href) => [href, href.startsWith('#') ? null : { href }]),
    });
    s.noteRemoved(out.removed, name);
    return out.doc;
  };
  if (s.target.pageId) return s.intoExisting(build);
  await s.createTree([
    { id: uuidv7(), title: name.replace(/\.docx$/i, '') || name, build, children: [] },
  ]);
}
