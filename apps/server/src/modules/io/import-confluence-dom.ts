import { CODE_LANGUAGES } from '@libro/editor';

// IO-03 Confluence 매크로 DOM 변환 (DB·세션 의존 없음 — 가져오기 변환 worker_threads에서도 쓴다, M5 보안 M-1)

const PANEL_ICONS: Record<string, string> = {
  information: 'ℹ️',
  note: '⚠️',
  warning: '⛔',
  tip: '💡',
};
const BRUSH: Record<string, string> = {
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
export function transformConfluence(root: HTMLElement, doc: Document): string[] {
  const unknown: string[] = [];
  // 페이지 머리·메타·바닥글·이동 경로
  root
    .querySelectorAll(
      '#breadcrumb-section, #breadcrumbs, .page-metadata, #footer, #footer-logo, .pageSection.group, script',
    )
    .forEach((e) => e.remove());
  // 정보·주의 패널 → 콜아웃
  for (const m of [...root.querySelectorAll('.confluence-information-macro')]) {
    const kind = /confluence-information-macro-(\w+)/.exec(
      [...m.classList].find((c) => /^confluence-information-macro-(?!body|icon)\w+$/.test(c)) ?? '',
    )?.[1];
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
    for (const child of [...content.childNodes]) body.appendChild(child);
    if (!body.childNodes.length) body.appendChild(doc.createElement('p'));
    callout.appendChild(body);
    m.replaceWith(callout);
  }
  // 코드 → 코드 블록
  for (const m of [...root.querySelectorAll('div.code.panel, div.codeContent, div.preformatted')]) {
    if (!m.isConnected) continue;
    const pre = m.querySelector('pre');
    if (!pre) continue;
    const params = pre.getAttribute('data-syntaxhighlighter-params') ?? '';
    const brush = /brush:\s*([\w#+-]+)/.exec(params)?.[1]?.toLowerCase();
    const lang = brush ? BRUSH[brush] : undefined;
    const out = doc.createElement('pre');
    const code = doc.createElement('code');
    if (lang && (CODE_LANGUAGES as readonly string[]).includes(lang))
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
    if (!m.isConnected) continue;
    const name =
      m.getAttribute('data-macro-name') ??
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
