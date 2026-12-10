import type { JSONContent } from '@tiptap/core';
import { generateHTML } from '@tiptap/html';
import { sanitize } from './sanitize.js';
import { createExtensions } from './schema/extensions.js';

/**
 * 정적 HTML (서버 PDF·내보내기 전용, 웹 화면에서는 쓰지 않는다). 먼저 스키마로 정화하고,
 * 스키마의 renderHTML로 그리므로 글자·속성은 DOM 직렬화가 이스케이프한다(HTML 문자열을 손으로 잇지 않는다).
 * node에서는 @tiptap/html이 happy-dom을 쓴다. 감싸는 요소는 `<div class="libro-doc">`, 스타일은 doc.css
 */
/** 정적 렌더 문구 (받는 사람 언어) */
const STATIC_LABELS = { ko: { database: '데이터베이스' }, en: { database: 'Database' } } as const;

export function renderStaticHtml(doc: JSONContent, options: { lang?: 'ko' | 'en' } = {}): string {
  const clean = sanitize(doc).doc;
  const labels = STATIC_LABELS[options.lang ?? 'ko'];
  return `<div class="libro-doc">${generateHTML(clean, createExtensions({ labels }))}</div>`;
}
