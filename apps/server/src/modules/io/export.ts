import { posix } from 'node:path';
import type { Database } from '@libro/db';
import type { ConvertProvider, StorageProvider } from '@libro/providers';
import { pageIdFromHref, toMarkdown, type JSONContent } from '@libro/editor';
import { IO_LIMITS, type ExportOptions, type PageKind } from '@libro/shared';
import { sql } from 'drizzle-orm';
import JSZip from 'jszip';
import type { Actor } from '../../common/auth/context.js';
import type { PermissionService } from '../../common/permission/permission.service.js';
import { uuidArray } from '../../common/permission/permission.service.js';
import { renderPrintHtml } from './convert/render-print.js';
import { IoFailure } from './io-errors.js';
import { buildPdfDocument, type PdfSection } from './pdf-document.js';

// IO-04 Markdown · IO-05 PDF 내보내기 (worker).
// 시작할 때의 권한으로 페이지 목록을 정하고(볼 수 없는 하위는 빠진다), 각 페이지를 읽기 직전에 다시 확인한다 (04 §8.9).

export interface ExportDeps {
  db: Database;
  storage: StorageProvider;
  perms: PermissionService;
  convert: ConvertProvider;
  /** 앱 주소 (끝 `/`) — 내보낸 문서 밖으로 나가는 페이지 링크 */
  appUrl: string;
}

interface ListedPage extends Record<string, unknown> {
  id: string;
  parent_id: string | null;
  title: string;
  kind: PageKind;
  depth: number;
  sort_key: string;
  /** UX-07 페이지 글꼴 (PDF도 화면과 같게) */
  font?: string;
}

export interface ExportResult {
  data: Uint8Array;
  fileName: string;
  contentType: string;
  pageCount: number;
}

const UNTITLED = '제목 없음';

/** 내보내기 문구 (내보낸 사람의 언어, users.locale 없으면 ko) */
export const EXPORT_LABELS = {
  ko: { untitled: '제목 없음', inaccessible: '접근할 수 없는 페이지', image: '이미지' },
  en: { untitled: 'Untitled', inaccessible: 'Page not available', image: 'Image' },
} as const;
export type ExportLang = keyof typeof EXPORT_LABELS;

/** 내보낸 사람의 언어·프로필 시간대 (users.locale·timezone, 없으면 ko·Asia/Seoul) */
export async function exporterLocale(
  d: Pick<ExportDeps, 'db'>,
  userId: string,
): Promise<{ lang: ExportLang; timeZone: string }> {
  const { rows } = await d.db.execute<{ locale: string | null; timezone: string | null }>(
    sql`SELECT locale, timezone FROM users WHERE id = ${userId}`,
  );
  return {
    lang: rows[0]?.locale === 'en' ? 'en' : 'ko',
    timeZone: rows[0]?.timezone || 'Asia/Seoul',
  };
}

/** 파일·폴더 이름으로 쓸 수 있게 (경로 문자·제어 문자 제거, 100자) */
export function safeName(title: string, fallback: string = UNTITLED): string {
  const s = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '_')
    .slice(0, 100)
    .trim();
  return s || fallback;
}

/** 내보낼 페이지 목록: 루트 + (하위 포함이면) 지금 볼 수 있는 하위. 트리 순서(부모 먼저, 형제는 sort_key) */
export async function listExportPages(
  d: ExportDeps,
  actor: Actor,
  rootId: string,
  includeChildren: boolean,
  max: number,
): Promise<ListedPage[]> {
  const ws = actor.workspaceId;
  const { rows } = await d.db.execute<ListedPage>(sql`
    SELECT id, parent_id, title, kind, depth, sort_key, font FROM pages
     WHERE workspace_id = ${ws} AND deleted_at IS NULL AND kind <> 'row' AND NOT is_inline_db
       AND (id = ${rootId} ${includeChildren ? sql`OR ancestor_ids @> ${uuidArray([rootId])}` : sql``})
     ORDER BY depth, sort_key COLLATE "C", id`);
  const root = rows.find((r) => r.id === rootId);
  if (!root) throw new IoFailure('IO_PAGE_UNAVAILABLE', '페이지를 볼 수 없습니다');
  const memo = new Map();
  const visible: ListedPage[] = [];
  for (const r of rows) if (await d.perms.pageRole(actor, r.id, memo)) visible.push(r);
  if (!visible.some((r) => r.id === rootId))
    throw new IoFailure('IO_PAGE_UNAVAILABLE', '페이지를 볼 수 없습니다');
  // 볼 수 없는 페이지 아래의 보이는 페이지는 가장 가까운 보이는 조상 아래로
  const ids = new Set(visible.map((r) => r.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = visible.map((r) => {
    let p = r.parent_id;
    while (p && !ids.has(p)) p = byId.get(p)?.parent_id ?? null;
    return { ...r, parent_id: r.id === rootId ? null : p };
  });
  // 트리 순서 (DFS)
  const kids = new Map<string | null, ListedPage[]>();
  for (const r of out) kids.set(r.parent_id, [...(kids.get(r.parent_id) ?? []), r]);
  const ordered: ListedPage[] = [];
  const walk = (pid: string | null) => {
    for (const r of (kids.get(pid) ?? []).sort((a, b) =>
      a.sort_key < b.sort_key ? -1 : a.sort_key > b.sort_key ? 1 : 0,
    ))
      if (ordered.length < max) {
        ordered.push(r);
        walk(r.id);
      }
  };
  walk(null);
  return ordered;
}

/** 읽기 직전 권한 재확인 (캐시 없이) + 본문 */
async function readPage(d: ExportDeps, actor: Actor, id: string) {
  const ok = await d.perms.can(actor, 'page.export', id);
  if (!ok.allowed) return null;
  const { rows } = await d.db.execute<{ content_json: JSONContent; title: string }>(sql`
    SELECT d.content_json, p.title FROM page_documents d JOIN pages p ON p.id = d.page_id
     WHERE d.workspace_id = ${actor.workspaceId} AND d.page_id = ${id} AND p.deleted_at IS NULL`);
  return rows[0] ?? null;
}

type Node = JSONContent & { attrs?: Record<string, unknown> };
/** JSON을 돌며 바꾼다 (새 객체) */
function mapDoc(n: Node, f: (n: Node) => Node | Node[]): Node {
  const content = n.content?.flatMap((c) => {
    const r = f(mapDoc(c as Node, f));
    return Array.isArray(r) ? r : [r];
  });
  return content ? { ...n, content } : n;
}

function fileIdsOf(doc: JSONContent): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    if ((n.type === 'image' || n.type === 'file') && typeof n.attrs?.fileId === 'string')
      out.push(n.attrs.fileId);
    n.content?.forEach((c) => walk(c as Node));
  };
  walk(doc as Node);
  return [...new Set(out)];
}

/** 이 페이지에 붙은(볼 수 있는) 처리 끝난 파일 */
async function loadFiles(d: ExportDeps, ws: string, pageId: string, ids: string[]) {
  if (!ids.length) return [];
  const { rows } = await d.db.execute<{
    id: string;
    name: string;
    storage_key: string;
    detected_mime: string | null;
    mime: string;
    size: string;
    thumb_keys: Record<string, string> | null;
  }>(sql`
    SELECT f.id, f.name, f.storage_key, f.detected_mime, f.mime, f.size, f.thumb_keys FROM files f
     WHERE f.workspace_id = ${ws} AND f.id = ANY(${uuidArray(ids)}) AND f.status = 'ready'
       AND (f.page_id = ${pageId} OR EXISTS (SELECT 1 FROM page_attachments a WHERE a.page_id = ${pageId} AND a.file_id = f.id))`);
  return rows;
}

// ── Markdown (IO-04) ─────────────────────────────────────

export async function exportMarkdown(
  d: ExportDeps,
  actor: Actor,
  rootId: string,
  opts: ExportOptions,
  onProgress: (pct: number) => Promise<void>,
): Promise<ExportResult> {
  const ws = actor.workspaceId;
  const L = EXPORT_LABELS[(await exporterLocale(d, actor.userId)).lang];
  const pages = await listExportPages(
    d,
    actor,
    rootId,
    opts.includeChildren,
    IO_LIMITS.exportPagesMax,
  );
  const kids = new Map<string | null, ListedPage[]>();
  for (const p of pages) kids.set(p.parent_id, [...(kids.get(p.parent_id) ?? []), p]);
  // 경로: 루트 `제목.md`, 하위는 `제목/하위.md` (형제 이름이 겹치면 " (2)")
  const pathOf = new Map<string, string>();
  const assign = (pid: string | null, dir: string) => {
    const used = new Set<string>();
    for (const p of kids.get(pid) ?? []) {
      let name = safeName(p.title, L.untitled);
      for (let i = 2; used.has(name.toLowerCase()); i++)
        name = `${safeName(p.title, L.untitled)} (${i})`;
      used.add(name.toLowerCase());
      pathOf.set(p.id, posix.join(dir, `${name}.md`));
      assign(p.id, posix.join(dir, name));
    }
  };
  assign(null, '');
  const titles = new Map(pages.map((p) => [p.id, p.title || L.untitled]));
  const outFiles = new Map<string, Uint8Array | string>();
  const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  let written = 0;
  for (const [i, p] of pages.entries()) {
    const page = await readPage(d, actor, p.id);
    await onProgress(Math.round(((i + 1) / pages.length) * 90));
    if (!page) continue;
    const here = pathOf.get(p.id)!;
    const rel = (target: string) =>
      encodePath(posix.relative(posix.dirname(here), target) || posix.basename(target));
    const pageHref = (id: string) => (pathOf.has(id) ? rel(pathOf.get(id)!) : `${d.appUrl}p/${id}`);
    const ids = fileIdsOf(page.content_json);
    const files = opts.includeAttachments ? await loadFiles(d, ws, p.id, ids) : [];
    const fileHref = new Map<string, string>();
    for (const f of files) {
      const target = posix.join('attachments', f.id, safeName(f.name));
      if (!outFiles.has(target)) outFiles.set(target, await d.storage.get(f.storage_key));
      fileHref.set(f.id, rel(target));
    }
    // 페이지 링크·멘션·하위 페이지 블록: 보이는 제목, 내보낸 페이지는 상대 경로
    const doc = mapDoc(page.content_json as Node, (n) => {
      if (n.type === 'pageRef' && typeof n.attrs?.pageId === 'string') {
        const id = n.attrs.pageId;
        const t = titles.get(id) ?? '페이지';
        return {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: `📄 ${t}`,
              marks: [{ type: 'link', attrs: { href: pageHref(id) } }],
            },
          ],
        };
      }
      if (n.type === 'mention' && n.attrs?.kind === 'page' && typeof n.attrs.id === 'string')
        return { ...n, attrs: { ...n.attrs, label: titles.get(n.attrs.id) ?? '페이지' } };
      if (n.type === 'text' && n.marks?.some((m) => m.type === 'link'))
        return {
          ...n,
          marks: n.marks.map((m) => {
            const id = m.type === 'link' ? pageIdFromHref(String(m.attrs?.href ?? '')) : null;
            return id ? { ...m, attrs: { ...m.attrs, href: pageHref(id) } } : m;
          }),
        };
      return n;
    });
    const md = toMarkdown(doc, {
      pageHref,
      fileHref: (id) => fileHref.get(id) ?? `${d.appUrl}p/${p.id}`,
    });
    outFiles.set(here, `# ${p.title || L.untitled}\n\n${md}`);
    written++;
  }
  if (!written) throw new IoFailure('IO_PAGE_UNAVAILABLE', '페이지를 볼 수 없습니다');
  const rootName = safeName(pages[0]!.title);
  if (outFiles.size === 1) {
    const only = [...outFiles.values()][0]!;
    return {
      data: Buffer.from(only),
      fileName: `${rootName}.md`,
      contentType: 'text/markdown; charset=utf-8',
      pageCount: written,
    };
  }
  const zip = new JSZip();
  for (const [p, data] of outFiles) zip.file(p, data);
  const buf = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await onProgress(95);
  return {
    data: buf,
    fileName: `${rootName}.zip`,
    contentType: 'application/zip',
    pageCount: written,
  };
}

// ── PDF (IO-05) ──────────────────────────────────────────

const RASTER = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
/** PDF 한 건에 넣는 이미지 전체 크기 */
const PDF_IMAGES_MAX_BYTES = 100 * 1024 * 1024;

export async function exportPdf(
  d: ExportDeps,
  actor: Actor,
  rootId: string,
  opts: ExportOptions,
  exportedBy: string,
  onProgress: (pct: number) => Promise<void>,
): Promise<ExportResult> {
  const ws = actor.workspaceId;
  const { lang, timeZone } = await exporterLocale(d, actor.userId);
  const L = EXPORT_LABELS[lang];
  const pages = await listExportPages(
    d,
    actor,
    rootId,
    opts.includeChildren,
    IO_LIMITS.pdfPagesMax,
  );
  const titles = new Map(pages.map((p) => [p.id, p.title || L.untitled]));
  const sections: PdfSection[] = [];
  let imageBytes = 0;
  for (const [i, p] of pages.entries()) {
    const page = await readPage(d, actor, p.id);
    await onProgress(Math.round(((i + 1) / pages.length) * 60));
    if (!page) continue;
    // 이미지: 스토리지에서 읽어 data URL (1200 썸네일이 있으면 그것)
    const files = await loadFiles(d, ws, p.id, fileIdsOf(page.content_json));
    const src = new Map<string, string>();
    for (const f of files) {
      const mime = f.detected_mime ?? f.mime;
      if (!RASTER.has(mime)) continue;
      const thumb = f.thumb_keys?.['1200'];
      const key = thumb ?? f.storage_key;
      const type = thumb ? 'image/webp' : mime;
      if (!thumb && Number(f.size) > 20 * 1024 * 1024) continue;
      // M5 보안 L-3: 더하기 전에 상한을 본다 (원본은 크기를 알고, 썸네일은 읽은 뒤 확인)
      const room = PDF_IMAGES_MAX_BYTES - imageBytes;
      if (room <= 0) break;
      if (!thumb && Number(f.size) > room) continue;
      const data = await d.storage
        .get(key, { maxBytes: Math.min(25 * 1024 * 1024, room) })
        .catch(() => null);
      if (!data || data.length > room) continue;
      imageBytes += data.length;
      src.set(f.id, `data:${type};base64,${data.toString('base64')}`);
    }
    // 내보낸 범위 밖 페이지도 지금 볼 수 있으면 제목을 보여 준다
    const memo = new Map();
    const extra = new Map<string, string | null>();
    const title = (id: string) => {
      if (titles.has(id)) return titles.get(id)!;
      return extra.get(id) ?? null;
    };
    for (const id of refsOf(page.content_json))
      if (!titles.has(id) && (await d.perms.pageRole(actor, id, memo))) {
        const { rows } = await d.db.execute<{ title: string }>(
          sql`SELECT title FROM pages WHERE workspace_id = ${ws} AND id = ${id}`,
        );
        extra.set(id, rows[0]?.title || L.untitled);
      }
    sections.push({
      title: p.title || L.untitled,
      font: p.font === 'serif' || p.font === 'mono' ? p.font : 'default',
      html: renderPrintHtml(page.content_json, {
        lang,
        labels: L,
        imageSrc: (id) => src.get(id) ?? null,
        pageTitle: title,
        pageHref: (id) => `${d.appUrl}p/${id}`,
      }),
    });
  }
  if (!sections.length) throw new IoFailure('IO_PAGE_UNAVAILABLE', '페이지를 볼 수 없습니다');
  const html = buildPdfDocument(sections, {
    title: sections[0]!.title,
    paper: opts.paper,
    orientation: opts.orientation,
    exportedBy,
    exportedAt: new Date(),
    lang,
    timeZone,
  });
  await onProgress(70);
  let pdf: Uint8Array;
  try {
    pdf = await d.convert.htmlToPdf(html, { scale: opts.scale, timeoutMs: IO_LIMITS.pdfTimeoutMs });
  } catch (err) {
    if ((err as Error).name === 'ConvertTimeoutError')
      throw new IoFailure('IO_TIMEOUT', 'PDF를 만드는 시간이 초과되었습니다');
    throw err;
  }
  return {
    data: pdf,
    fileName: `${safeName(sections[0]!.title)}.pdf`,
    contentType: 'application/pdf',
    pageCount: sections.length,
  };
}

/** 문서가 가리키는 페이지 ID (하위 페이지 블록·멘션·링크) */
function refsOf(doc: JSONContent): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => {
    if (n.type === 'pageRef' && typeof n.attrs?.pageId === 'string') out.add(n.attrs.pageId);
    if (n.type === 'mention' && n.attrs?.kind === 'page' && typeof n.attrs.id === 'string')
      out.add(n.attrs.id);
    for (const m of n.marks ?? []) {
      const id = m.type === 'link' ? pageIdFromHref(String(m.attrs?.href ?? '')) : null;
      if (id) out.add(id);
    }
    n.content?.forEach((c) => walk(c as Node));
  };
  walk(doc as Node);
  return [...out];
}
