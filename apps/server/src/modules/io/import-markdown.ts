import { posix } from 'node:path';
import type { JSONContent } from '@libro/editor';
import { uuidv7 } from 'uuidv7';
import type { ImportFileRef } from './convert/html-import.js';
import type { ConvertMode, DocTables, ImageResult, LinkResult } from './convert/convert-tasks.js';
import { leadingHeading, stripFrontMatter } from './convert/markdown-import.js';
import {
  cleanTitle,
  isRasterImage,
  mimeByName,
  type ImportSession,
  type PlannedPage,
} from './import-session.js';
import type { ZipFiles } from './zip.js';

// IO-01 Markdown 가져오기. .md 하나 또는 .zip(폴더 → 페이지 트리).
// - 폴더 페이지 본문: 폴더 안 index.md·README.md 또는 폴더와 같은 이름의 형제 `<폴더>.md`
// - 링크 치환 2단계: ① 모든 .md·폴더에 페이지 ID를 먼저 정한다 ② 본문을 만들 때 상대 링크를 `/p/<id>`로 바꾼다
// - 상대 경로 이미지·첨부는 zip에서 꺼내 올린다(같은 파일은 한 번만). 바깥 주소 이미지는 링크로 남긴다

const isMd = (p: string) => /\.(md|markdown)$/i.test(p);
const baseName = (p: string) => posix.basename(p).replace(/\.(md|markdown)$/i, '');
const natural = (a: string, b: string) =>
  a.localeCompare(b, 'ko', { numeric: true, sensitivity: 'base' });
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** 페이지 제목과 본문 (프런트매터 title → 맨 앞 # 제목 → 파일 이름) */
export function titleAndBody(text: string, fallback: string): { title: string; body: string } {
  const fm = stripFrontMatter(text);
  if (fm.title) return { title: fm.title, body: fm.body };
  const h = leadingHeading(fm.body);
  if (h.title) return { title: h.title, body: h.body };
  return { title: fallback, body: fm.body };
}

/** 상대 참조 → zip 안 경로 (바깥이면 null) */
export function resolveRef(baseDir: string, ref: string): string | null {
  let p = ref.split('#')[0]!.split('?')[0]!;
  if (!p) return null;
  try {
    p = decodeURIComponent(p);
  } catch {
    /* 그대로 */
  }
  const joined = p.startsWith('/') ? p.slice(1) : posix.join(baseDir, p);
  const norm = posix.normalize(joined).replace(/\/$/, '');
  if (!norm || norm === '.' || norm.startsWith('..')) return null;
  return norm;
}

interface Ctx {
  s: ImportSession;
  files: ZipFiles;
  /** zip 경로(.md·폴더) → 페이지 ID */
  pageIds: Map<string, string>;
  /** 올린 파일 캐시 (zip 경로 → 참조, null = 올리지 못함) */
  uploaded: Map<string, ImportFileRef | null>;
}

async function ensureUploaded(c: Ctx, path: string) {
  if (c.uploaded.has(path)) return c.uploaded.get(path)!;
  const data = c.files.get(path);
  const ref = data ? await c.s.uploadFile(posix.basename(path), data, mimeByName(path)) : null;
  c.uploaded.set(path, ref);
  return ref;
}

/** 본문 HTML의 참조를 먼저 모아(worker) 올리고, 참조별 결과를 표로 만든다 */
export async function prepareHooks(
  c: Ctx,
  html: string,
  baseDir: string,
  where: string,
  mode: ConvertMode,
  /** 링크 대상 경로 → 페이지 ID 찾기 (Confluence는 .html 경로) */
  pageOf: (path: string) => string | undefined = (p) => c.pageIds.get(p),
): Promise<{ tables: DocTables; refs: { images: string[]; links: string[] } }> {
  const refs = await c.s.convert('collectRefs', html, mode);
  const local = (r: string) => !SCHEME.test(r) && !r.startsWith('//') && !r.startsWith('#');
  for (const src of refs.images.filter(local)) {
    const p = resolveRef(baseDir, src);
    if (p && c.files.has(p) && !isMd(p)) await ensureUploaded(c, p);
  }
  for (const href of refs.links.filter(local)) {
    const p = resolveRef(baseDir, href);
    if (p && c.files.has(p) && !pageOf(p) && !isMd(p)) await ensureUploaded(c, p);
  }
  const image = (src: string): ImageResult => {
    if (/^https?:\/\//i.test(src)) {
      c.s.warn('external_image', src);
      return { href: src };
    }
    if (!local(src)) return null;
    const p = resolveRef(baseDir, src);
    const ref = p ? c.uploaded.get(p) : undefined;
    if (!ref) {
      if (!p || !c.files.has(p)) c.s.warn('missing_target', `${where}: ${src}`);
      return null;
    }
    // 래스터가 아니면(SVG 등) 본문 끝 첨부 블록으로
    return isRasterImage(ref.mime ?? '') ? { fileId: ref.fileId } : { file: ref };
  };
  const link = (href: string): LinkResult => {
    if (!local(href)) return { href };
    const p = resolveRef(baseDir, href);
    const page = p ? pageOf(p) : undefined;
    if (page) return { href: `/p/${page}` };
    const ref = p ? c.uploaded.get(p) : undefined;
    if (ref) return { file: ref };
    c.s.warn('missing_target', `${where}: ${href}`);
    return null;
  };
  return {
    refs,
    tables: {
      images: refs.images.map((src) => [src, image(src)]),
      links: refs.links.map((href) => [href, link(href)]),
    },
  };
}

async function mdDoc(c: Ctx, body: string, baseDir: string, where: string): Promise<JSONContent> {
  const html = await c.s.convert('mdHtml', body);
  const { tables } = await prepareHooks(c, html, baseDir, where, 'markdown');
  const r = await c.s.convert('toDoc', html, 'markdown', tables);
  c.s.noteRemoved(r.removed, where);
  return r.doc;
}

/** .md 하나 */
export async function importMarkdownFile(s: ImportSession, name: string, data: Buffer) {
  const text = new TextDecoder('utf-8').decode(data);
  const c: Ctx = { s, files: new Map(), pageIds: new Map(), uploaded: new Map() };
  const { title, body } = titleAndBody(text, baseName(name) || name);
  const build = () => mdDoc(c, body, '', name);
  if (s.target.pageId) return s.intoExisting(build);
  await s.createTree([{ id: uuidv7(), title, build, children: [] }]);
}

/** .zip: 폴더 구조 → 페이지 트리 */
export async function importMarkdownZip(s: ImportSession, files: ZipFiles) {
  const mdPaths = [...files.keys()].filter(isMd);
  const dirs = new Set<string>();
  for (const p of mdPaths) {
    let d = posix.dirname(p);
    while (d !== '.' && d !== '') {
      dirs.add(d);
      d = posix.dirname(d);
    }
  }
  const pageIds = new Map<string, string>();
  const c: Ctx = { s, files, pageIds, uploaded: new Map() };
  // ① 폴더·.md에 ID를 먼저 정한다 (폴더 본문 파일은 폴더 페이지와 같은 ID)
  const folderBody = new Map<string, string>();
  for (const d of dirs) {
    pageIds.set(d, uuidv7());
    const inside = mdPaths.find(
      (p) => posix.dirname(p) === d && /^(index|readme)\.(md|markdown)$/i.test(posix.basename(p)),
    );
    const sibling = mdPaths.find((p) => p.replace(/\.(md|markdown)$/i, '') === d);
    const bodyPath = inside ?? sibling;
    if (bodyPath) folderBody.set(d, bodyPath);
  }
  for (const [d, p] of folderBody) pageIds.set(p, pageIds.get(d)!);
  const consumed = new Set(folderBody.values());
  for (const p of mdPaths) if (!pageIds.has(p)) pageIds.set(p, uuidv7());

  const nodeFor = (key: string, isDir: boolean): PlannedPage => {
    const id = pageIds.get(key)!;
    const src = isDir ? folderBody.get(key) : key;
    const fallback = isDir ? posix.basename(key) : baseName(key);
    let title = fallback;
    let body = '';
    if (src) {
      const text = new TextDecoder('utf-8').decode(files.get(src)!);
      if (isDir) {
        // 폴더 페이지 제목은 폴더 이름 (프런트매터 title이 있으면 그것)
        const fm = stripFrontMatter(text);
        title = fm.title ?? fallback;
        body = fm.body;
      } else ({ title, body } = titleAndBody(text, fallback));
    }
    const baseDir = src ? posix.dirname(src).replace(/^\.$/, '') : key;
    return {
      id,
      title: cleanTitle(title) || fallback,
      build: async () => (src ? mdDoc(c, body, baseDir, src) : null),
      children: isDir ? childrenOf(key) : [],
    };
  };
  const childrenOf = (dir: string): PlannedPage[] => {
    const parentOf = (p: string) => posix.dirname(p).replace(/^\.$/, '');
    const items: Array<{ name: string; make: () => PlannedPage }> = [];
    for (const d of dirs)
      if (parentOf(d) === dir)
        items.push({ name: posix.basename(d), make: () => nodeFor(d, true) });
    for (const p of mdPaths)
      if (parentOf(p) === dir && !consumed.has(p))
        items.push({ name: baseName(p), make: () => nodeFor(p, false) });
    return items.sort((a, b) => natural(a.name, b.name)).map((i) => i.make());
  };
  await s.createTree(childrenOf(''));
}
