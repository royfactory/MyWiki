import { posix } from 'node:path';
import { CODE_LANGUAGES } from '@libro/editor';
import { uuidv7 } from 'uuidv7';
import { htmlToDoc, parseHtmlDocument } from './convert/html-import.js';
import { IoFailure } from './io-errors.js';
import { prepareHooks, resolveRef } from './import-markdown.js';
import { cleanTitle } from './import-session.js';
// IO-03 Confluence 스페이스 HTML 내보내기 zip → 페이지 트리(index.html 목차), 첨부, 내부 링크.
// 매크로: 정보·주의·경고·팁 패널 → 콜아웃, 코드 → 코드 블록, 목차 → 목차. 나머지는 글자로 남기고 보고한다.
// 권한은 가져오지 않는다(대상 위치의 상속을 따름) → 보고에 항상 안내.
const PANEL_ICONS = {
    information: 'ℹ️',
    note: '⚠️',
    warning: '⛔',
    tip: '💡',
};
const BRUSH = {
    js: 'javascript',
    javascript: 'javascript',
    ts: 'typescript',
    typescript: 'typescript',
    py: 'python',
    python: 'python',
    java: 'java',
    sql: 'sql',
    xml: 'xml',
    html: 'xml',
    bash: 'bash',
    shell: 'bash',
    sh: 'bash',
    csharp: 'csharp',
    'c#': 'csharp',
    cpp: 'cpp',
    c: 'c',
    css: 'css',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    go: 'go',
    kotlin: 'kotlin',
    ruby: 'ruby',
    rust: 'rust',
    swift: 'swift',
    diff: 'diff',
    text: 'plaintext',
    none: 'plaintext',
};
/** 매크로 변환 (DOM 손질). 변환하지 않은 매크로 이름을 돌려준다 */
export function transformConfluence(root, doc) {
    const unknown = [];
    // 페이지 머리·메타·바닥글·이동 경로
    root
        .querySelectorAll('#breadcrumb-section, #breadcrumbs, .page-metadata, #footer, #footer-logo, .pageSection.group, script')
        .forEach((e) => e.remove());
    // 정보·주의 패널 → 콜아웃
    for (const m of [...root.querySelectorAll('.confluence-information-macro')]) {
        const kind = /confluence-information-macro-(\w+)/.exec([...m.classList].find((c) => /^confluence-information-macro-(?!body|icon)\w+$/.test(c)) ?? '')?.[1];
        const callout = doc.createElement('div');
        callout.setAttribute('data-type', 'callout');
        callout.setAttribute('data-icon', PANEL_ICONS[kind ?? 'information'] ?? 'ℹ️');
        const body = doc.createElement('div');
        body.setAttribute('data-callout-body', '');
        const title = m.querySelector(':scope > .title, :scope > p.title');
        if (title?.textContent?.trim()) {
            const p = doc.createElement('p');
            const b = doc.createElement('strong');
            b.textContent = title.textContent.trim();
            p.appendChild(b);
            body.appendChild(p);
        }
        const content = m.querySelector('.confluence-information-macro-body') ?? m;
        for (const child of [...content.childNodes])
            body.appendChild(child);
        if (!body.childNodes.length)
            body.appendChild(doc.createElement('p'));
        callout.appendChild(body);
        m.replaceWith(callout);
    }
    // 코드 → 코드 블록
    for (const m of [...root.querySelectorAll('div.code.panel, div.codeContent, div.preformatted')]) {
        if (!m.isConnected)
            continue;
        const pre = m.querySelector('pre');
        if (!pre)
            continue;
        const params = pre.getAttribute('data-syntaxhighlighter-params') ?? '';
        const brush = /brush:\s*([\w#+-]+)/.exec(params)?.[1]?.toLowerCase();
        const lang = brush ? BRUSH[brush] : undefined;
        const out = doc.createElement('pre');
        const code = doc.createElement('code');
        if (lang && CODE_LANGUAGES.includes(lang))
            code.className = `language-${lang}`;
        code.textContent = pre.textContent ?? '';
        out.appendChild(code);
        (m.closest('div.code.panel') ?? m).replaceWith(out);
    }
    // 목차 → 목차 블록
    for (const m of [...root.querySelectorAll('.toc-macro, [data-macro-name="toc"]')]) {
        const toc = doc.createElement('div');
        toc.setAttribute('data-type', 'toc');
        m.replaceWith(toc);
    }
    // 그 밖의 매크로: 글자로 남기고 이름을 보고
    for (const m of [
        ...root.querySelectorAll('[data-macro-name], [class*="-macro"], .panel, .expand-container'),
    ]) {
        if (!m.isConnected)
            continue;
        const name = m.getAttribute('data-macro-name') ??
            /([\w-]+)-macro\b/.exec(m.className)?.[1] ??
            (m.classList.contains('expand-container') ? 'expand' : 'panel');
        unknown.push(name);
        m.removeAttribute('data-macro-name');
        m.removeAttribute('class');
    }
    // 아이콘·이모티콘 이미지
    for (const img of [...root.querySelectorAll('img.emoticon, img[src^="images/icons/"]')]) {
        img.replaceWith(doc.createTextNode(img.getAttribute('alt') ?? ''));
    }
    return unknown;
}
/** index.html 목차(중첩 ul) → 트리. 없으면 평평한 목록 */
export function parseIndex(indexHtml, baseDir, files) {
    const d = parseHtmlDocument(indexHtml);
    const local = (href) => {
        if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#'))
            return null;
        const p = resolveRef(baseDir, href);
        return p && /\.html?$/i.test(p) && files.has(p) && !/(^|\/)index\.html?$/i.test(p) ? p : null;
    };
    const seen = new Set();
    const fromUl = (ul) => [...ul.children]
        .filter((li) => li.tagName === 'LI')
        .flatMap((li) => {
        const a = [...li.children].find((c) => c.tagName === 'A') ?? li.querySelector(':scope > * > a, a');
        const path = local(a?.getAttribute('href') ?? null);
        const nested = [...li.children].filter((c) => c.tagName === 'UL');
        const kids = nested.flatMap(fromUl);
        if (!path || seen.has(path))
            return kids;
        seen.add(path);
        return [{ path, title: (a?.textContent ?? '').trim(), children: kids }];
    });
    const tops = [...d.body.querySelectorAll('ul')].filter((ul) => !ul.parentElement?.closest('ul') &&
        [...ul.querySelectorAll('a')].some((a) => local(a.getAttribute('href'))));
    const tree = tops.flatMap(fromUl);
    // 목차에 없는 페이지는 맨 위 끝에
    for (const p of [...files.keys()].sort())
        if (posix.dirname(p).replace(/^\.$/, '') === baseDir &&
            local(posix.basename(p)) &&
            !seen.has(p)) {
            seen.add(p);
            tree.push({ path: p, title: '', children: [] });
        }
    return tree;
}
function pageTitle(html, fallback) {
    const d = parseHtmlDocument(html);
    const t = d.querySelector('#title-text')?.textContent ?? d.querySelector('title')?.textContent ?? '';
    // "스페이스 : 페이지" 형식이면 페이지 이름만
    const clean = t.replace(/\s+/g, ' ').trim();
    const i = clean.indexOf(' : ');
    return (i >= 0 ? clean.slice(i + 3) : clean) || fallback;
}
function mainContent(html) {
    const d = parseHtmlDocument(html);
    const main = d.querySelector('#main-content') ?? d.querySelector('.wiki-content') ?? d.body;
    // 첨부 목록 영역은 밖에 있으므로 따로 가져온다
    const att = [...d.querySelectorAll('.pageSection.group')].find((s) => s.querySelector('#attachments, h2#attachments'));
    return `${main.innerHTML}${att ? `<div class="libro-attachments">${att.innerHTML}</div>` : ''}`;
}
export async function importConfluence(s, files) {
    const index = [...files.keys()]
        .filter((p) => /(^|\/)index\.html?$/i.test(p))
        .sort((a, b) => a.split('/').length - b.split('/').length)[0];
    if (!index)
        throw new IoFailure('IO_INVALID_FILE', 'Confluence 내보내기의 index.html이 없습니다');
    const baseDir = posix.dirname(index).replace(/^\.$/, '');
    const tree = parseIndex(files.get(index).toString('utf8'), baseDir, files);
    if (!tree.length)
        throw new IoFailure('IO_NOTHING_TO_IMPORT', '가져올 페이지가 없습니다');
    s.warn('confluence_permissions');
    const pageIds = new Map();
    const walk = (ns) => ns.forEach((n) => (pageIds.set(n.path, uuidv7()), walk(n.children)));
    walk(tree);
    const c = { s, files, pageIds, uploaded: new Map() };
    const plan = (n) => {
        const html = files.get(n.path).toString('utf8');
        const title = cleanTitle(pageTitle(html, n.title || posix.basename(n.path)));
        const dir = posix.dirname(n.path).replace(/^\.$/, '');
        return {
            id: pageIds.get(n.path),
            title,
            children: n.children.map(plan),
            build: async () => {
                const body = mainContent(html);
                let attachments = [];
                const transform = (root, doc) => {
                    // 첨부 목록 → 본문 끝 파일 블록 (링크 글자는 버린다)
                    attachments = [];
                    for (const box of [...root.querySelectorAll('.libro-attachments')]) {
                        for (const a of box.querySelectorAll('a[href]'))
                            attachments.push(a.getAttribute('href'));
                        box.remove();
                    }
                    const names = transformConfluence(root, doc);
                    for (const m of names)
                        s.warn('confluence_macro', m);
                };
                // 참조 모으기 단계: 첨부 목록 링크도 함께 올린다 (매크로 보고는 변환 단계에서 한 번만)
                const hooks = await prepareHooks(c, body, dir, n.path, (root, doc) => void transformConfluence(root, doc), (p) => pageIds.get(p));
                const out = htmlToDoc(body, {
                    transform,
                    image: hooks.image,
                    link: hooks.link,
                    extraFiles: () => attachments
                        .map((h) => resolveRef(dir, h))
                        .map((p) => (p ? c.uploaded.get(p) : null))
                        .filter((x) => !!x),
                });
                s.noteRemoved(out.removed, n.path);
                return out.doc;
            },
        };
    };
    await s.createTree(tree.map(plan));
}
//# sourceMappingURL=import-confluence.js.map