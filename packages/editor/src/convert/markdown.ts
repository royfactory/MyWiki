import type { JSONContent } from '@tiptap/core';
import { bookmarkDomain } from '../schema/nodes/bookmark.js';
import { mentionText } from '../schema/nodes/mention.js';

// IO-04 Markdown 내보내기(JSON → Markdown). 정화된 문서를 받는다. 표는 GFM, 할 일은 `- [ ]`.
// 파일·이미지는 `file:<fileId>`로 남기고 내보내기 작업(worker)이 실제 경로로 바꾼다.

export interface MarkdownOptions {
  /** 페이지 링크 주소 (기본 `/p/<id>`) */
  pageHref?: (pageId: string) => string;
  /** 파일·이미지 주소 (기본 `file:<id>`) */
  fileHref?: (fileId: string) => string;
}

const esc = (s: string) => s.replace(/([\\`*_[\]#<>|~])/g, '\\$1');
const escUrl = (s: string) => s.replace(/[()\s]/g, (c) => encodeURIComponent(c));

function inline(nodes: JSONContent[] | undefined, o: Required<MarkdownOptions>): string {
  let out = '';
  for (const n of nodes ?? []) {
    if (n.type === 'text') {
      let t = esc(n.text ?? '');
      const marks = n.marks ?? [];
      const has = (m: string) => marks.some((x) => x.type === m);
      if (has('code')) t = `\`${(n.text ?? '').replace(/`/g, '\\`')}\``;
      if (has('bold')) t = `**${t}**`;
      if (has('italic')) t = `*${t}*`;
      if (has('strike')) t = `~~${t}~~`;
      const link = marks.find((m) => m.type === 'link');
      if (link && typeof link.attrs?.href === 'string') t = `[${t}](${escUrl(link.attrs.href)})`;
      out += t;
    } else if (n.type === 'hardBreak') out += '  \n';
    else if (n.type === 'mention') {
      const a = n.attrs ?? {};
      out +=
        a.kind === 'page' && typeof a.id === 'string'
          ? `[${esc(mentionText(a) || a.id)}](${o.pageHref(a.id)})`
          : esc(mentionText(a));
    }
  }
  return out;
}

function block(n: JSONContent, o: Required<MarkdownOptions>, indent = ''): string[] {
  const kids = (c = n.content) => (c ?? []).flatMap((x) => block(x, o, indent));
  const a = n.attrs ?? {};
  switch (n.type) {
    case 'paragraph':
      return [indent + inline(n.content, o)];
    case 'heading':
      return [`${indent}${'#'.repeat(Number(a.level) || 1)} ${inline(n.content, o)}`];
    case 'blockquote':
      return kids().map((l) => `> ${l}`);
    case 'callout':
      return kids().map((l, i) => (i === 0 ? `> ${a.icon ?? '💡'} ${l}` : `> ${l}`));
    case 'codeBlock': {
      const text = (n.content ?? []).map((t) => t.text ?? '').join('');
      const fence = text.includes('```') ? '````' : '```';
      return [
        `${indent}${fence}${a.language ?? ''}`,
        ...text.split('\n').map((l) => indent + l),
        `${indent}${fence}`,
      ];
    }
    case 'horizontalRule':
      return [`${indent}---`];
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return (n.content ?? []).flatMap((item, i) => {
        const marker =
          n.type === 'orderedList'
            ? `${Number(a.start ?? 1) + i}.`
            : n.type === 'taskList'
              ? `- [${item.attrs?.checked ? 'x' : ' '}]`
              : '-';
        const lines = (item.content ?? []).flatMap((c) => block(c, o, ''));
        const pad = ' '.repeat(marker.length + 1);
        return lines.map((l, j) => (j === 0 ? `${indent}${marker} ${l}` : `${indent}${pad}${l}`));
      });
    case 'details': {
      const [summary, content] = n.content ?? [];
      return [
        `${indent}<details><summary>${inline(summary?.content, o)}</summary>`,
        '',
        ...kids(content?.content),
        '',
        `${indent}</details>`,
      ];
    }
    case 'image':
      return typeof a.fileId === 'string'
        ? [`${indent}![${esc(String(a.caption ?? a.alt ?? ''))}](${o.fileHref(a.fileId)})`]
        : [];
    case 'file':
      return typeof a.fileId === 'string'
        ? [`${indent}[${esc(String(a.name ?? a.fileId))}](${o.fileHref(a.fileId)})`]
        : [];
    case 'bookmark':
      return typeof a.url === 'string'
        ? [`${indent}[${esc(bookmarkDomain(a.url) || a.url)}](${escUrl(a.url)})`]
        : [];
    case 'pageRef':
      return typeof a.pageId === 'string'
        ? [`${indent}[${a.kind === 'subpage' ? '📄 ' : ''}${a.pageId}](${o.pageHref(a.pageId)})`]
        : [];
    case 'toc':
      return [`${indent}[TOC]`];
    case 'databaseView':
      // DB-01 인라인 DB는 링크 한 줄 (행은 DB의 CSV 내보내기로)
      return typeof a.databaseId === 'string'
        ? [`${indent}[🗃 ${a.databaseId}](${o.pageHref(a.databaseId)})`]
        : [];
    case 'table': {
      const rows = (n.content ?? []).map((r) =>
        (r.content ?? []).map((c) =>
          (c.content ?? [])
            .map((p) => inline(p.content, o))
            .join(' ')
            .replace(/\|/g, '\\|'),
        ),
      );
      if (!rows.length) return [];
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) =>
        `${indent}| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
      return [line(rows[0]!), `${indent}|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)];
    }
    default:
      return kids();
  }
}

export function toMarkdown(doc: JSONContent, options: MarkdownOptions = {}): string {
  const o: Required<MarkdownOptions> = {
    pageHref: options.pageHref ?? ((id) => `/p/${id}`),
    fileHref: options.fileHref ?? ((id) => `file:${id}`),
  };
  const out: string[] = [];
  for (const n of doc.content ?? []) {
    const lines = block(n, o);
    if (lines.length) out.push(lines.join('\n'));
  }
  return `${out.join('\n\n').replace(/\n{3,}/g, '\n\n')}\n`;
}
