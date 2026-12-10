import MarkdownIt from 'markdown-it';
import { htmlToDoc, markTaskLists, } from './html-import.js';
// IO-01 Markdown 가져오기: CommonMark + GFM(표·취소선·할 일). 프런트매터는 버린다(title만 제목 후보로 돌려준다).
// 원시 HTML은 받지 않는다(html: false → 글자로 남음). 링크·이미지 치환은 htmlToDoc 훅으로
const md = new MarkdownIt('default', { html: false, linkify: false, breaks: false });
/** 맨 앞 `---\n…\n---` (YAML) 또는 `+++ … +++` (TOML) 블록을 떼어 낸다 */
export function stripFrontMatter(text) {
    const src = text.replace(/^\uFEFF/, '');
    const m = /^(---|\+\+\+)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?:\r?\n|$)/.exec(src);
    if (!m)
        return { body: src, title: null };
    const t = /^title\s*[:=]\s*(.+)$/m.exec(m[2]);
    const title = t
        ? t[1]
            .trim()
            .replace(/^(['"])(.*)\1$/, '$2')
            .trim() || null
        : null;
    return { body: src.slice(m[0].length), title };
}
/** 문서 맨 앞 `# 제목` 한 줄 (페이지 제목으로 쓰고 본문에서 뺀다) */
export function leadingHeading(body) {
    const m = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(body);
    if (!m)
        return { title: null, body };
    return { title: m[1].trim(), body: body.slice(m[0].length) };
}
export function markdownToHtml(text) {
    return md.render(text);
}
export function markdownToDoc(text, hooks = {}) {
    return htmlToDoc(markdownToHtml(text), {
        ...hooks,
        transform: (root, doc) => {
            markTaskLists(root);
            hooks.transform?.(root, doc);
        },
    });
}
//# sourceMappingURL=markdown-import.js.map