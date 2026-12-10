import { pageIdFromHref, renderStaticHtml, type JSONContent } from '@libro/editor';
import { parseHtmlDocument } from './html-import.js';

// IO-05 PDF용 인쇄 HTML (서버 worker 전용). renderStaticHtml 결과를 화면 노드 뷰와 같은 구조로 다듬는다:
// 토글은 펼침(06 §8), 이미지는 호출자가 준 주소(data URL), 하위 페이지·페이지 멘션은 볼 수 있는 제목만, 목차는 제목 블록에서.
// 글자는 모두 DOM API(textContent·setAttribute)로 넣는다 — HTML 문자열을 손으로 잇지 않는다.

export interface PrintRenderOptions {
  /** 정적 렌더 문구 언어 (인라인 DB 자리 표시 등). 기본 ko */
  lang?: 'ko' | 'en';
  /** 이미지 fileId → img src (보통 data URL). null이면 빈 틀 + 대체 글자 */
  imageSrc?: (fileId: string) => string | null;
  /** 볼 수 있는 페이지의 제목. null = 볼 수 없음(제목을 드러내지 않는다) */
  pageTitle?: (pageId: string) => string | null;
  /** 페이지 링크 주소 (절대 URL). null이면 링크를 벗긴다 */
  pageHref?: (pageId: string) => string | null;
  labels?: { untitled?: string; inaccessible?: string; image?: string };
}

export function renderPrintHtml(doc: JSONContent, o: PrintRenderOptions = {}): string {
  const untitled = o.labels?.untitled ?? '제목 없음';
  const inaccessible = o.labels?.inaccessible ?? '접근할 수 없는 페이지';
  const d = parseHtmlDocument(`<body>${renderStaticHtml(doc, { lang: o.lang ?? 'ko' })}</body>`);
  const root = d.body.firstElementChild as HTMLElement;
  const title = (id: string) => {
    const t = o.pageTitle?.(id);
    return t === null || t === undefined ? null : t || untitled;
  };

  // 토글: 노드 뷰 구조(div.is-open > button + div > summary, detailsContent)로, 펼친 상태
  for (const det of [...root.querySelectorAll('details')]) {
    const div = d.createElement('div');
    for (const a of [...det.attributes]) if (a.name !== 'open') div.setAttribute(a.name, a.value);
    div.setAttribute('data-type', 'details');
    div.classList.add('is-open');
    const btn = d.createElement('button');
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-hidden', 'true');
    const body = d.createElement('div');
    while (det.firstChild) body.appendChild(det.firstChild);
    div.append(btn, body);
    det.replaceWith(div);
  }
  // 이미지
  for (const fig of [...root.querySelectorAll('figure[data-type="image"]')]) {
    const id = fig.getAttribute('data-file-id');
    const frame = fig.querySelector('.libro-image-frame');
    const src = id ? (o.imageSrc?.(id) ?? null) : null;
    const alt = fig.getAttribute('data-alt') ?? '';
    const width = Number(fig.getAttribute('data-width'));
    if (src && frame) {
      const img = d.createElement('img');
      img.setAttribute('src', src);
      img.setAttribute('alt', alt);
      if (width > 0) img.setAttribute('style', `width:${Math.round(width)}px;max-width:100%`);
      frame.replaceWith(img);
    } else if (frame) frame.textContent = alt || (o.labels?.image ?? '이미지');
  }
  // 하위 페이지·페이지 링크 블록
  for (const ref of [...root.querySelectorAll('div[data-type="page-ref"]')]) {
    const id = ref.getAttribute('data-page-id') ?? '';
    const t = title(id);
    const href = t !== null ? o.pageHref?.(id) : null;
    const label = `📄 ${t ?? inaccessible}`;
    if (href) {
      const a = d.createElement('a');
      a.setAttribute('href', href);
      a.textContent = label;
      ref.replaceChildren(a);
    } else ref.textContent = label;
  }
  // 페이지 멘션 (label은 저장 때 비운다 → 볼 수 있으면 지금 제목)
  for (const m of [...root.querySelectorAll('span[data-type="mention"][data-kind="page"]')]) {
    const id = m.getAttribute('data-id') ?? '';
    m.textContent = `@${title(id) ?? inaccessible}`;
  }
  // 내부 페이지 링크 → 절대 주소, 볼 수 없으면 링크를 벗긴다
  for (const a of [...root.querySelectorAll('a[href]')]) {
    const id = pageIdFromHref(a.getAttribute('href') ?? '');
    if (!id) continue;
    const href = title(id) !== null ? o.pageHref?.(id) : null;
    if (href) a.setAttribute('href', href);
    else a.removeAttribute('href');
  }
  // 목차: 같은 문서의 제목 1~3
  const headings = [...root.querySelectorAll('h1, h2, h3')];
  for (const toc of [...root.querySelectorAll('div[data-type="toc"]')]) {
    const ul = d.createElement('ul');
    ul.className = 'libro-toc-list';
    for (const h of headings) {
      const li = d.createElement('li');
      li.className = `libro-toc-item libro-toc-${h.tagName.toLowerCase()}`;
      li.textContent = h.textContent ?? '';
      ul.appendChild(li);
    }
    toc.replaceChildren(ul);
  }
  return root.outerHTML;
}
