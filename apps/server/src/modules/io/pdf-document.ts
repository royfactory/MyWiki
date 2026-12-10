import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHtmlDocument } from './convert/html-import.js';

// IO-05 PDF 문서 틀: 06 §8 인쇄 규격. 토큰(@libro/ui tokens.css) + 블록 스타일(@libro/editor doc.css, 인쇄 규칙 포함)
// + Pretendard Variable·D2Coding(코드)·마루 부리(명조)(data URL로 내장, 06 §3.1) + @page 여백 상자(머리글 워드마크·문서 제목, 바닥글 "세아리브로 · 내보낸 사람 · 시각" · 쪽 번호).
// 머리글·바닥글은 Chromium page.pdf 템플릿 대신 CSS 여백 상자를 쓴다 — 본문과 같은 글꼴(한글)을 쓸 수 있다.

const require = createRequire(import.meta.url);

/** 저장소 루트 (pnpm-workspace.yaml). 서버는 @libro/ui에 의존하지 않으므로 tokens.css는 파일로 읽는다 (07 §2) */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('repo root not found (pnpm-workspace.yaml)');
}

let assets: { css: string } | null = null;
function loadAssets() {
  if (assets) return assets;
  const tokens = readFileSync(join(repoRoot(), 'packages/ui/src/styles/tokens.css'), 'utf8');
  const doc = readFileSync(require.resolve('@libro/editor/styles/doc.css'), 'utf8');
  const fontPath = join(
    dirname(require.resolve('pretendard/package.json')),
    'dist/web/variable/woff2/PretendardVariable.woff2',
  );
  const font = readFileSync(fontPath).toString('base64');
  const face = `@font-face{font-family:'Pretendard Variable';font-weight:45 920;font-style:normal;font-display:block;src:url(data:font/woff2;base64,${font}) format('woff2');}`;
  assets = { css: `${face}\n${tokens}\n${doc}` };
  return assets;
}

/**
 * 06 §3.1 선택 글꼴 (웹 apps/web/public/fonts와 같은 파일 — 같은 npm 재배포본을 서버 의존으로 둔다. 서버는 웹 앱에 의존하지 않는다).
 * D2Coding: 코드 블록·인라인 코드·고정폭 페이지, 마루 부리: 명조 페이지. 쓰는 문서에만 넣는다(각 1.5~3MB)
 */
const OPTIONAL_FONTS = {
  mono: {
    family: 'D2Coding',
    pkg: '@kfonts/d2coding/package.json',
    files: [
      [400, 'D2Coding.woff2'],
      [700, 'D2CodingBold.woff2'],
    ],
  },
  serif: {
    family: 'MaruBuri',
    pkg: '@kfonts/maruburi/package.json',
    files: [
      [400, 'MaruBuri-Regular.woff2'],
      [700, 'MaruBuri-Bold.woff2'],
    ],
  },
} as const;
const optionalFaces = new Map<keyof typeof OPTIONAL_FONTS, string>();
function optionalFace(kind: keyof typeof OPTIONAL_FONTS): string {
  const hit = optionalFaces.get(kind);
  if (hit) return hit;
  const f = OPTIONAL_FONTS[kind];
  const dir = dirname(require.resolve(f.pkg));
  const css = f.files
    .map(
      ([weight, file]) =>
        `@font-face{font-family:'${f.family}';font-weight:${weight};font-style:normal;font-display:block;src:url(data:font/woff2;base64,${readFileSync(join(dir, file)).toString('base64')}) format('woff2');}`,
    )
    .join('\n');
  optionalFaces.set(kind, css);
  return css;
}

/** 이 문서에 필요한 선택 글꼴: 고정폭 페이지 또는 코드(블록·인라인) → D2Coding, 명조 페이지 → 마루 부리 */
export function pdfFontsFor(sections: PdfSection[]): Array<'mono' | 'serif'> {
  const out: Array<'mono' | 'serif'> = [];
  if (sections.some((s) => s.font === 'mono' || /<(code|pre)\b/i.test(s.html))) out.push('mono');
  if (sections.some((s) => s.font === 'serif')) out.push('serif');
  return out;
}

/** CSS 문자열 리터럴 (따옴표·역슬래시·줄바꿈·`<` 이스케이프) */
export function cssString(s: string): string {
  return `"${s.replace(/[\\"\n\r\f<>]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;
}

/** 06 §0.3 임시 심볼(웹 BrandSymbol과 같은 모양, 08 T3 원본 SVG 전), CI 블루 */
const SYMBOL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#0077C8" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h9.5a3 3 0 0 1 3 3V19.5H8a3 3 0 0 1-3-3z"/><path d="M8.5 9h5.5M8.5 12.5h5.5"/><path d="M17.5 15.5 21 19.5h-3.5z" fill="#0077C8"/></svg>`;
const SYMBOL_URL = `data:image/svg+xml;base64,${Buffer.from(SYMBOL_SVG).toString('base64')}`;

export interface PdfSection {
  title: string;
  /** renderPrintHtml 결과 (`<div class="libro-doc">…`) */
  html: string;
  /** UX-07 페이지 글꼴 (data-font → --font-body) */
  font?: 'default' | 'serif' | 'mono';
}

export interface PdfDocumentOptions {
  /** 내보낸 사람의 언어 (html lang·바닥글 제품 이름·시각 형식). 기본 ko */
  lang?: 'ko' | 'en';
  /** 내보낸 사람의 프로필 시간대 (바닥글 시각). 기본 Asia/Seoul */
  timeZone?: string;
  title: string;
  paper: 'A4' | 'Letter';
  orientation: 'portrait' | 'landscape';
  exportedBy: string;
  exportedAt: Date;
}

/**
 * 바닥글 시각: 내보낸 사람의 프로필 시간대(없거나 잘못되면 Asia/Seoul)와 언어 형식 (UX-02).
 * ko "2026. 12. 10. 오후 2:30 GMT+9" · en "Dec 10, 2026, 2:30 PM GMT+9"
 */
export function exportStamp(d: Date, timeZone = 'Asia/Seoul', lang: 'ko' | 'en' = 'ko'): string {
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ko-KR', {
      timeZone: tz,
      year: 'numeric',
      month: lang === 'en' ? 'short' : 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(d);
  try {
    return fmt(timeZone);
  } catch {
    return fmt('Asia/Seoul');
  }
}

export function buildPdfDocument(sections: PdfSection[], o: PdfDocumentOptions): string {
  const { css } = loadAssets();
  // 내보낸 사람의 언어 (제품 이름 06 §11: ko 세아리브로 / en SAE-A Libro)
  const product = o.lang === 'en' ? 'SAE-A Libro' : '세아리브로';
  const footer = `${product} · ${o.exportedBy} · ${exportStamp(o.exportedAt, o.timeZone, o.lang)}`;
  const print = `
@page {
  size: ${o.paper} ${o.orientation};
  margin: 22mm 20mm 18mm 20mm;
  @top-left { content: url(${SYMBOL_URL}) " SAE-A Libro"; color: var(--p-blue-600); font: 700 13pt 'Pretendard Variable', sans-serif; vertical-align: bottom; padding-bottom: 3mm; }
  @top-right { content: ${cssString(o.title)}; color: var(--text-secondary); font: 400 9pt 'Pretendard Variable', sans-serif; vertical-align: bottom; padding-bottom: 3mm; }
  @bottom-left { content: ${cssString(footer)}; color: var(--text-secondary); font: 400 8pt 'Pretendard Variable', sans-serif; vertical-align: top; padding-top: 3mm; }
  @bottom-right { content: counter(page) " / " counter(pages); color: var(--text-secondary); font: 400 8pt 'Pretendard Variable', sans-serif; vertical-align: top; padding-top: 3mm; }
}
html, body { margin: 0; padding: 0; background: var(--bg-canvas, #fff); }
body { font-family: var(--font-body); color: var(--text-primary); }
.libro-print-page + .libro-print-page { break-before: page; }
.libro-print-title { font: var(--doc-title); margin: 0 0 16px; color: var(--text-primary); word-break: keep-all; }
.libro-doc { padding-bottom: 0 !important; }
.libro-doc .libro-image img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
.libro-doc [data-type='details'] > button { visibility: visible; }
.libro-toc-list { list-style: none; margin: 0; padding: 0; }
.libro-toc-h2 { padding-left: 16px; }
.libro-toc-h3 { padding-left: 32px; }
`;
  const d = parseHtmlDocument(
    `<!doctype html><html lang="${o.lang === 'en' ? 'en' : 'ko'}"><head><meta charset="utf-8"><title></title><style></style></head><body></body></html>`,
  );
  d.title = o.title;
  const faces = pdfFontsFor(sections).map(optionalFace).join('\n');
  d.querySelector('style')!.textContent = `${faces}\n${css}\n${print}`;
  for (const s of sections) {
    const section = d.createElement('section');
    section.className = 'libro-print-page';
    if (s.font === 'serif' || s.font === 'mono') section.setAttribute('data-font', s.font);
    const h = d.createElement('h1');
    h.className = 'libro-print-title';
    h.textContent = s.title;
    section.appendChild(h);
    // 본문은 renderPrintHtml이 DOM으로 만든 직렬화 결과 (이스케이프됨)
    const tpl = d.createElement('div');
    tpl.innerHTML = s.html;
    while (tpl.firstChild) section.appendChild(tpl.firstChild);
    d.body.appendChild(section);
  }
  return `<!doctype html>\n${d.documentElement.outerHTML}`;
}
