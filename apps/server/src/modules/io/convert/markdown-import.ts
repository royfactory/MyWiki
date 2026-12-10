import MarkdownIt from 'markdown-it';
import {
  htmlToDoc,
  markTaskLists,
  type HtmlImportHooks,
  type HtmlImportResult,
} from './html-import.js';

// IO-01 Markdown 가져오기: CommonMark + GFM(표·취소선·할 일). 프런트매터는 버린다(title만 제목 후보로 돌려준다).
// 원시 HTML은 받지 않는다(html: false → 글자로 남음). 링크·이미지 치환은 htmlToDoc 훅으로

const md = new MarkdownIt('default', { html: false, linkify: false, breaks: false });

export interface FrontMatter {
  body: string;
  /** 프런트매터 title (따옴표 제거) */
  title: string | null;
}

/** 맨 앞 `---\n…\n---` (YAML) 또는 `+++ … +++` (TOML) 블록을 떼어 낸다 */
export function stripFrontMatter(text: string): FrontMatter {
  const src = text.replace(/^\uFEFF/, '');
  const m = /^(---|\+\+\+)[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { body: src, title: null };
  const t = /^title\s*[:=]\s*(.+)$/m.exec(m[2]!);
  const title = t
    ? t[1]!
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .trim() || null
    : null;
  return { body: src.slice(m[0].length), title };
}

/** 문서 맨 앞 `# 제목` 한 줄 (페이지 제목으로 쓰고 본문에서 뺀다) */
export function leadingHeading(body: string): { title: string | null; body: string } {
  // M5 보안 M-1: 정규식 대신 첫 줄만 잘라 한 번 훑는다 (긴 공백 줄에서 역추적 폭주가 없게)
  const lead = body.length - body.trimStart().length;
  const nl = body.indexOf('\n', lead);
  const end = nl < 0 ? body.length : nl;
  let line = body.slice(lead, end);
  if (line.endsWith('\r')) line = line.slice(0, -1);
  const m = /^#[ \t]+/.exec(line);
  if (!m) return { title: null, body };
  let e = line.length;
  while (e > m[0].length && ' \t#'.includes(line[e - 1]!)) e--;
  const title = line.slice(m[0].length, e).trim();
  if (!title) return { title: null, body };
  return { title, body: body.slice(nl < 0 ? body.length : nl + 1) };
}

export function markdownToHtml(text: string): string {
  return md.render(text);
}

export function markdownToDoc(text: string, hooks: HtmlImportHooks = {}): HtmlImportResult {
  return htmlToDoc(markdownToHtml(text), {
    ...hooks,
    transform: (root, doc) => {
      markTaskLists(root);
      hooks.transform?.(root, doc);
    },
  });
}
