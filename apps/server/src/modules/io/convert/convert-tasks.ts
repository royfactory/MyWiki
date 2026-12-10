import { createConvertProvider } from '@libro/providers';
import type { JSONContent } from '@libro/editor';
import { transformConfluence } from '../import-confluence-dom.js';
import {
  collectHtmlRefs,
  htmlToDoc,
  markTaskLists,
  parseHtmlDocument,
  type ImportFileRef,
} from './html-import.js';
import { markdownToHtml } from './markdown-import.js';

// M5 보안 M-1: worker_threads 안에서 도는 순수 변환 (입력·출력은 구조화 복제 가능한 값만).
// 훅(함수)은 넘길 수 없어서, 호출자가 참조별 결과를 표(tables)로 미리 계산해 넘긴다

export type ConvertMode = 'plain' | 'markdown' | 'confluence';
export type ImageResult = { fileId: string } | { href: string } | { file: ImportFileRef } | null;
export type LinkResult = { href: string } | { file: ImportFileRef } | null;

export interface DocTables {
  images: Array<[string, ImageResult]>;
  links: Array<[string, LinkResult]>;
  /** Confluence 첨부 목록 href → 올린 파일 */
  attachments?: Array<[string, ImportFileRef]>;
}

export interface IndexNode {
  path: string;
  title: string;
  children: IndexNode[];
}

const modeTransform = (mode: ConvertMode) =>
  mode === 'markdown'
    ? (root: HTMLElement) => markTaskLists(root)
    : mode === 'confluence'
      ? (root: HTMLElement, doc: Document) => void transformConfluence(root, doc)
      : undefined;

export const TASKS = {
  mdHtml: (text: string) => markdownToHtml(text),

  collectRefs: (html: string, mode: ConvertMode) => collectHtmlRefs(html, modeTransform(mode)),

  toDoc: (
    html: string,
    mode: ConvertMode,
    t: DocTables,
  ): { doc: JSONContent; removed: string[]; macros: string[] } => {
    const images = new Map(t.images);
    const links = new Map(t.links);
    const att = new Map(t.attachments ?? []);
    let attachments: string[] = [];
    const macros: string[] = [];
    const transform =
      mode === 'confluence'
        ? (root: HTMLElement, doc: Document) => {
            // 첨부 목록 → 본문 끝 파일 블록 (링크 글자는 버린다)
            attachments = [];
            for (const box of [...root.querySelectorAll('.libro-attachments')]) {
              for (const a of box.querySelectorAll('a[href]'))
                attachments.push(a.getAttribute('href')!);
              box.remove();
            }
            macros.push(...transformConfluence(root, doc));
          }
        : modeTransform(mode);
    const out = htmlToDoc(html, {
      ...(transform ? { transform } : {}),
      image: (src) => images.get(src) ?? null,
      link: (href) => (links.has(href) ? links.get(href)! : { href }),
      extraFiles: () => attachments.map((h) => att.get(h)).filter((x): x is ImportFileRef => !!x),
    });
    return { ...out, macros };
  },

  /** Confluence 페이지 HTML → 제목·본문(#main-content + 첨부 목록) */
  confluencePage: (html: string, fallback: string): { title: string; body: string } => {
    const d = parseHtmlDocument(html);
    const t =
      d.querySelector('#title-text')?.textContent ?? d.querySelector('title')?.textContent ?? '';
    const clean = t.replace(/\s+/g, ' ').trim();
    const i = clean.indexOf(' : ');
    const main = d.querySelector('#main-content') ?? d.querySelector('.wiki-content') ?? d.body;
    const att = [...d.querySelectorAll('.pageSection.group')].find((s) =>
      s.querySelector('#attachments, h2#attachments'),
    );
    return {
      title: (i >= 0 ? clean.slice(i + 3) : clean) || fallback,
      body: `${main.innerHTML}${att ? `<div class="libro-attachments">${att.innerHTML}</div>` : ''}`,
    };
  },

  /** index.html 목차(중첩 ul) → 트리. resolved: 목차 href → zip 경로(호출자가 미리 해석) */
  confluenceIndex: (indexHtml: string, resolved: Array<[string, string]>): IndexNode[] => {
    const map = new Map(resolved);
    const d = parseHtmlDocument(indexHtml);
    const local = (href: string | null) => (href ? (map.get(href) ?? null) : null);
    const seen = new Set<string>();
    const fromUl = (ul: Element): IndexNode[] =>
      [...ul.children]
        .filter((li) => li.tagName === 'LI')
        .flatMap((li) => {
          const a =
            [...li.children].find((c) => c.tagName === 'A') ??
            li.querySelector(':scope > * > a, a');
          const path = local(a?.getAttribute('href') ?? null);
          const nested = [...li.children].filter((c) => c.tagName === 'UL');
          const kids = nested.flatMap(fromUl);
          if (!path || seen.has(path)) return kids;
          seen.add(path);
          return [{ path, title: (a?.textContent ?? '').trim(), children: kids }];
        });
    const tops = [...d.body.querySelectorAll('ul')].filter(
      (ul) =>
        !ul.parentElement?.closest('ul') &&
        [...ul.querySelectorAll('a')].some((a) => local(a.getAttribute('href'))),
    );
    return tops.flatMap(fromUl);
  },

  /** 목차에서 href 모으기 (해석은 호출자가) */
  indexHrefs: (indexHtml: string): string[] => {
    const d = parseHtmlDocument(indexHtml);
    return [...new Set([...d.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!))];
  },

  docxToHtml: async (docx: Uint8Array) =>
    createConvertProvider({ driver: 'local' }).docxToHtml(docx),
} as const;

export type ConvertTasks = typeof TASKS;
export type TaskName = keyof ConvertTasks;
