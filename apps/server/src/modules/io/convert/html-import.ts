import {
  BLOCK_ID_TYPES,
  createExtensions,
  newBlockId,
  sanitize,
  type JSONContent,
} from '@libro/editor';
import { generateJSON } from '@tiptap/html';
import { Window } from 'happy-dom';
import { stripFileNodes } from '../../../collab/file-nodes.js';

// IO-01~03 가져오기: HTML(markdown-it·mammoth·Confluence 결과) → 스키마 JSON. 서버 worker 전용(DOM은 happy-dom).
// 순서: 위험 요소 제거 → 호출자 변환(transform, 예: Confluence 매크로) → 이미지·링크 치환 → 스키마 파싱 → sanitize → blockId.
// 스크립트·이벤트 속성·위험 URL은 여기서 한 번, sanitize(href 허용 목록·스키마 밖 노드)에서 한 번 더 걸러진다 (IO-06).

export interface ImportFileRef {
  fileId: string;
  name: string;
  size: number | null;
  mime: string | null;
}

export interface HtmlImportHooks {
  /**
   * 이미지 src → 올린 파일(fileId) / 링크로 남김(href) / null(alt 글자만 남김).
   * 동기 함수 — 비동기 업로드는 먼저 collectHtmlRefs로 주소를 모아 끝낸 뒤 결과 맵으로 답한다
   */
  image?: (
    src: string,
    alt: string,
  ) => { fileId: string } | { href: string } | { file: ImportFileRef } | null;
  /** 링크 href → 바꾼 주소 / 첨부 파일(본문 끝에 파일 블록으로 모은다, 링크는 글자만) / null(링크를 벗기고 글자만) */
  link?: (href: string) => { href: string } | { file: ImportFileRef } | null;
  /** 파싱 전 DOM 손질 (Confluence 매크로 → 콜아웃·코드·목차 등) */
  transform?: (root: HTMLElement, doc: Document) => void;
  /** 본문 끝에 덧붙일 첨부 (transform 뒤에 부른다 — 예: Confluence 첨부 목록) */
  extraFiles?: () => ImportFileRef[];
}

export interface HtmlImportResult {
  doc: JSONContent;
  /** sanitize가 버린 것 (보고용) */
  removed: string[];
}

const DANGEROUS =
  'script, style, iframe, frame, frameset, object, embed, link, meta, base, form, noscript, template, svg, math';

let win: Window | null = null;
/** 문자열 → 비활성 문서 (DOMParser: 스크립트 실행·리소스 로드 없음) */
export function parseHtmlDocument(html: string): Document {
  win ??= new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
      disableComputedStyleRendering: true,
    },
  });
  const parser = new win.DOMParser();
  return parser.parseFromString(html, 'text/html') as unknown as Document;
}

/** 이미지 src와 링크 href를 모은다 (업로드할 대상 고르기) */
export function collectHtmlRefs(
  html: string,
  transform?: HtmlImportHooks['transform'],
): { images: string[]; links: string[] } {
  const doc = parseHtmlDocument(html);
  strip(doc.body);
  transform?.(doc.body, doc);
  const images = [...doc.body.querySelectorAll('img[src]')].map((e) => e.getAttribute('src')!);
  const links = [...doc.body.querySelectorAll('a[href]')].map((e) => e.getAttribute('href')!);
  return { images: [...new Set(images)], links: [...new Set(links)] };
}

/**
 * 원본이 가져와도 되는 data-* (Confluence 매크로 판단용). 그 밖의 data-*는 지운다 —
 * 스키마 parseHTML이 쓰는 마커(data-type·data-file-id·data-page-id·data-user-id …)를 원본이 직접 넣으면
 * 남의 파일·페이지·사람 노드를 만들 수 있다 (M5 보안 H-1). 마커는 이 모듈의 변환 단계만 붙인다
 */
const SOURCE_DATA_ATTRS = new Set(['data-macro-name', 'data-syntaxhighlighter-params']);

function strip(root: HTMLElement) {
  root.querySelectorAll(DANGEROUS).forEach((e) => e.remove());
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (
        n.startsWith('on') ||
        n === 'style' ||
        n === 'srcdoc' ||
        n === 'formaction' ||
        (n.startsWith('data-') && !SOURCE_DATA_ATTRS.has(n))
      )
        el.removeAttribute(a.name);
    }
  }
}

function unwrap(el: Element) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
}

/** `[ ] 글` / `[x] 글`로 시작하는 목록 항목 → 할 일 목록 (GFM task list) */
export function markTaskLists(root: HTMLElement) {
  for (const ul of [...root.querySelectorAll('ul')]) {
    const items = [...ul.children].filter((c) => c.tagName === 'LI');
    if (!items.length) continue;
    const marks = items.map((li) => {
      const walker = li.ownerDocument.createTreeWalker(li, 4 /* SHOW_TEXT */);
      let t = walker.nextNode() as Text | null;
      while (t && !t.data.trim()) t = walker.nextNode() as Text | null;
      const m = t ? /^\s*\[( |x|X)\]\s?/.exec(t.data) : null;
      return m && t ? { t, m } : null;
    });
    if (marks.some((m) => !m)) continue;
    ul.setAttribute('data-type', 'taskList');
    items.forEach((li, i) => {
      const { t, m } = marks[i]!;
      t.data = t.data.slice(m[0].length);
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', m[1] === ' ' ? 'false' : 'true');
    });
  }
}

/** 파싱 결과에 blockId 붙이기 (UniqueID 플러그인은 편집기에서만 돈다) */
function assignBlockIds(n: JSONContent): JSONContent {
  const out: JSONContent = { ...n };
  if ((BLOCK_ID_TYPES as readonly string[]).includes(n.type ?? '') && !n.attrs?.blockId)
    out.attrs = { ...(n.attrs ?? {}), blockId: newBlockId() };
  if (n.content) out.content = n.content.map(assignBlockIds);
  return out;
}

export function htmlToDoc(html: string, hooks: HtmlImportHooks = {}): HtmlImportResult {
  const doc = parseHtmlDocument(html);
  const root = doc.body;
  strip(root);
  hooks.transform?.(root, doc);
  // 제목 4~6 → 3 (스키마는 1~3)
  for (const h of [...root.querySelectorAll('h4, h5, h6')]) {
    const h3 = doc.createElement('h3');
    while (h.firstChild) h3.appendChild(h.firstChild);
    h.replaceWith(h3);
  }
  const files = new Map<string, ImportFileRef>();
  const inserted = new Set<string>();
  // 이미지 → 이미지 블록 / 링크 / 첨부 블록(끝에 모음) / 글자
  for (const img of [...root.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? '';
    const alt = (img.getAttribute('alt') ?? '').slice(0, 1000);
    const r = src && hooks.image ? hooks.image(src, alt) : null;
    if (r && 'fileId' in r) {
      inserted.add(r.fileId.toLowerCase());
      const fig = doc.createElement('figure');
      fig.setAttribute('data-type', 'image');
      fig.setAttribute('data-file-id', r.fileId);
      if (alt) fig.setAttribute('data-alt', alt);
      // 문단 안 이미지는 블록이므로 문단 밖으로 (빈 문단이 남지 않게)
      const p = img.closest('p');
      if (p) {
        img.remove();
        if (!p.textContent?.trim() && !p.querySelector('img, a, br')) p.replaceWith(fig);
        else {
          // 같은 문단의 이미지가 여럿이면 순서대로
          let at: Element = p;
          while (at.nextElementSibling?.hasAttribute('data-hoisted')) at = at.nextElementSibling;
          fig.setAttribute('data-hoisted', '');
          at.after(fig);
        }
      } else img.replaceWith(fig);
    } else if (r && 'href' in r) {
      const a = doc.createElement('a');
      a.setAttribute('href', r.href);
      a.textContent = alt || r.href;
      img.replaceWith(a);
    } else {
      if (r && 'file' in r) files.set(r.file.fileId, r.file);
      img.replaceWith(doc.createTextNode(alt));
    }
  }
  // 링크 → 바꾼 주소 / 첨부 파일 블록(끝에 모음) / 글자
  for (const a of [...root.querySelectorAll('a')]) {
    const href = a.getAttribute('href');
    if (!href) {
      unwrap(a);
      continue;
    }
    const r = hooks.link ? hooks.link(href) : { href };
    if (r && 'href' in r) {
      for (const attr of [...a.attributes]) if (attr.name !== 'href') a.removeAttribute(attr.name);
      a.setAttribute('href', r.href);
    } else {
      if (r && 'file' in r) files.set(r.file.fileId, r.file);
      unwrap(a);
    }
  }
  for (const f of hooks.extraFiles?.() ?? []) files.set(f.fileId, f);
  for (const f of files.values()) {
    inserted.add(f.fileId.toLowerCase());
    const div = doc.createElement('div');
    div.setAttribute('data-type', 'file');
    div.setAttribute('data-file-id', f.fileId);
    div.setAttribute('data-name', f.name.slice(0, 255));
    if (f.size !== null) div.setAttribute('data-size', String(f.size));
    if (f.mime) div.setAttribute('data-mime', f.mime);
    root.appendChild(div);
  }
  const json = generateJSON(root.innerHTML, createExtensions()) as JSONContent;
  const clean = sanitize(json);
  // H-1: 이 변환이 직접 넣은(=이번 가져오기에서 올린) 파일만 남긴다
  const kept = stripFileNodes(clean.doc, inserted);
  return { doc: assignBlockIds(kept), removed: clean.removed };
}
