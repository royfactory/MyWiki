import { posix } from 'node:path';
import { uuidv7 } from 'uuidv7';
import type { ImportFileRef } from './convert/html-import.js';
import type { IndexNode } from './convert/convert-tasks.js';
import { IoFailure } from './io-errors.js';
import { prepareHooks, resolveRef } from './import-markdown.js';
import { cleanTitle, type ImportSession, type PlannedPage } from './import-session.js';
import type { ZipFiles } from './zip.js';

// IO-03 Confluence 스페이스 HTML 내보내기 zip → 페이지 트리(index.html 목차), 첨부, 내부 링크.
// 매크로: 정보·주의·경고·팁 패널 → 콜아웃, 코드 → 코드 블록, 목차 → 목차. 나머지는 글자로 남기고 보고한다.
// 권한은 가져오지 않는다(대상 위치의 상속을 따름) → 보고에 항상 안내.

export { transformConfluence } from './import-confluence-dom.js';

/** index.html 목차(중첩 ul) → 트리 (DOM은 worker). 목차에 없는 같은 폴더 페이지는 맨 위 끝에 */
async function parseIndex(
  s: ImportSession,
  indexHtml: string,
  baseDir: string,
  files: ZipFiles,
): Promise<IndexNode[]> {
  const local = (href: string | null) => {
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return null;
    const p = resolveRef(baseDir, href);
    return p && /\.html?$/i.test(p) && files.has(p) && !/(^|\/)index\.html?$/i.test(p) ? p : null;
  };
  const hrefs = await s.convert('indexHrefs', indexHtml);
  const resolved = hrefs
    .map((h) => [h, local(h)] as const)
    .filter((x): x is readonly [string, string] => !!x[1])
    .map(([h, p]) => [h, p] as [string, string]);
  const tree = await s.convert('confluenceIndex', indexHtml, resolved);
  const seen = new Set<string>();
  const mark = (ns: IndexNode[]) => ns.forEach((n) => (seen.add(n.path), mark(n.children)));
  mark(tree);
  for (const p of [...files.keys()].sort())
    if (
      posix.dirname(p).replace(/^\.$/, '') === baseDir &&
      local(posix.basename(p)) &&
      !seen.has(p)
    ) {
      seen.add(p);
      tree.push({ path: p, title: '', children: [] });
    }
  return tree;
}

export async function importConfluence(s: ImportSession, files: ZipFiles) {
  const index = [...files.keys()]
    .filter((p) => /(^|\/)index\.html?$/i.test(p))
    .sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!index) throw new IoFailure('IO_INVALID_FILE', 'Confluence 내보내기의 index.html이 없습니다');
  const baseDir = posix.dirname(index).replace(/^\.$/, '');
  const tree = await parseIndex(s, files.get(index)!.toString('utf8'), baseDir, files);
  if (!tree.length) throw new IoFailure('IO_NOTHING_TO_IMPORT', '가져올 페이지가 없습니다');
  s.warn('confluence_permissions');
  const pageIds = new Map<string, string>();
  const walk = (ns: IndexNode[]) =>
    ns.forEach((n) => (pageIds.set(n.path, uuidv7()), walk(n.children)));
  walk(tree);
  const c = { s, files, pageIds, uploaded: new Map<string, ImportFileRef | null>() };
  // 제목·본문 추출(DOM)은 worker에서 먼저 (계획에 제목이 필요하다)
  const info = new Map<string, { title: string; body: string }>();
  const collect = async (ns: IndexNode[]) => {
    for (const n of ns) {
      info.set(
        n.path,
        await s.convert(
          'confluencePage',
          files.get(n.path)!.toString('utf8'),
          n.title || posix.basename(n.path),
        ),
      );
      await collect(n.children);
    }
  };
  await collect(tree);
  const plan = (n: IndexNode): PlannedPage => {
    const page = info.get(n.path)!;
    const dir = posix.dirname(n.path).replace(/^\.$/, '');
    return {
      id: pageIds.get(n.path)!,
      title: cleanTitle(page.title),
      children: n.children.map(plan),
      build: async () => {
        // 참조 모으기 단계: 첨부 목록 링크도 함께 올린다 (매크로 보고는 변환 단계에서 한 번만)
        const { tables, refs } = await prepareHooks(c, page.body, dir, n.path, 'confluence', (p) =>
          pageIds.get(p),
        );
        const attachments: Array<[string, ImportFileRef]> = [];
        for (const h of refs.links) {
          const p = resolveRef(dir, h);
          const ref = p ? c.uploaded.get(p) : null;
          if (ref) attachments.push([h, ref]);
        }
        const out = await s.convert('toDoc', page.body, 'confluence', { ...tables, attachments });
        for (const m of out.macros) s.warn('confluence_macro', m);
        s.noteRemoved(out.removed, n.path);
        return out.doc;
      },
    };
  };
  await s.createTree(tree.map(plan));
}
