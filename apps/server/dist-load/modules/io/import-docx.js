import { uuidv7 } from 'uuidv7';
import { htmlToDoc } from './convert/html-import.js';
import { IoFailure } from './io-errors.js';
import { isRasterImage } from './import-session.js';
import { isZip, readZip } from './zip.js';
// IO-02 Word 가져오기: mammoth(docx → HTML, 이미지 추출, ConvertProvider) → 정화 → 스키마 JSON.
// 제목 스타일·목록·표·굵게/기울임/밑줄·링크·이미지는 블록으로, 변환하지 못한 요소(도형·머리글·바닥글·각주)는 보고에 남긴다.
/** docx(zip) 구조에서 mammoth가 버리거나 바꾸는 요소를 센다 */
export function inspectDocx(files) {
    const out = [];
    const text = (p) => files.get(p)?.toString('utf8') ?? '';
    const body = text('word/document.xml');
    const shapes = (body.match(/<wps:wsp\b/g)?.length ?? 0) +
        (body.match(/<wpg:wgp\b/g)?.length ?? 0) +
        (body.match(/<v:(shape|rect|oval|line|roundrect)\b(?![^>]*\btype="#_x0000_t75")/g)?.length ??
            0) +
        (body.match(/<c:chart\b/g)?.length ?? 0) +
        (body.match(/<w:txbxContent\b/g)?.length ?? 0);
    if (shapes)
        out.push({ code: 'docx_shape', detail: `도형·텍스트 상자·차트 ${shapes}개` });
    for (const p of files.keys()) {
        const m = /^word\/(header|footer)\d*\.xml$/.exec(p);
        if (m && /<w:t\b[^>]*>[^<]*\S/.test(text(p)))
            out.push({ code: 'docx_header_footer', detail: m[1] === 'header' ? '머리글' : '바닥글' });
    }
    for (const [p, label] of [
        ['word/footnotes.xml', '각주'],
        ['word/endnotes.xml', '미주'],
    ]) {
        const n = [...text(p).matchAll(/<w:(?:footnote|endnote)\b([^>]*)>/g)].filter((x) => !/w:type="(separator|continuationSeparator|continuationNotice)"/.test(x[1])).length;
        if (n)
            out.push({ code: 'docx_footnote', detail: `${label} ${n}개` });
    }
    return out;
}
export async function importDocx(s, convert, name, data, limits) {
    if (!isZip(data))
        throw new IoFailure('IO_INVALID_FILE', 'docx 파일이 아닙니다');
    const parts = await readZip(data, limits);
    if (!parts.has('word/document.xml'))
        throw new IoFailure('IO_INVALID_FILE', 'docx 본문이 없습니다');
    for (const w of inspectDocx(parts))
        s.warn(w.code, w.detail);
    let r;
    try {
        r = await convert.docxToHtml(data);
    }
    catch {
        throw new IoFailure('IO_INVALID_FILE', 'docx를 읽을 수 없습니다');
    }
    for (const m of r.warnings)
        s.warn('docx_other', m);
    const build = async () => {
        const refs = new Map();
        for (const [i, img] of r.images.entries()) {
            const ext = img.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin';
            const ref = await s.uploadFile(`${img.name}.${ext}`, img.data, img.mime);
            if (ref)
                refs.set(i, { fileId: ref.fileId, raster: isRasterImage(img.mime) });
        }
        const out = htmlToDoc(r.html, {
            image: (src) => {
                const m = /^libro-image:(\d+)$/.exec(src);
                const ref = m ? refs.get(Number(m[1])) : undefined;
                return ref?.raster ? { fileId: ref.fileId } : null;
            },
            // 각주 참조(#footnote-1)·책갈피 같은 문서 안 앵커는 링크를 벗긴다
            link: (href) => (href.startsWith('#') ? null : { href }),
        });
        s.noteRemoved(out.removed, name);
        return out.doc;
    };
    if (s.target.pageId)
        return s.intoExisting(build);
    await s.createTree([
        { id: uuidv7(), title: name.replace(/\.docx$/i, '') || name, build, children: [] },
    ]);
}
//# sourceMappingURL=import-docx.js.map