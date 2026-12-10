import type { JSONContent } from '@tiptap/core';
import { pageIdFromHref } from './href.js';
import { mentionText } from './schema/nodes/mention.js';

// 04 §6.3 파생 추출: 저장할 때마다 content_json에서 다시 만든다(collab 저장 트랜잭션).
// 입력은 sanitize를 거친 문서라고 가정한다. React·DOM 없이 JSON만 다룬다.

/** text_content의 블록 구분자 (05 page_documents.text_content): `<블록 글자>\u001F<blockId>\n` */
export const BLOCK_SEPARATOR = '\u001F';

export interface ExtractedHeading {
  blockId: string | null;
  level: number;
  text: string;
}
export interface ExtractedPageLink {
  pageId: string;
  blockId: string | null;
  /** mention: 인라인 페이지 멘션, subpage·link: pageRef 블록, href: 내부 링크 마크 */
  via: 'mention' | 'subpage' | 'link' | 'href';
}
export interface ExtractedUserMention {
  userId: string;
  blockId: string | null;
}
export interface Extracted {
  /** 검색·버전 비교용 텍스트. 글자가 있는 블록마다 한 줄 */
  text: string;
  /** page_headings (목차, 블록 앵커) — 문서 순서 */
  headings: ExtractedHeading[];
  /** page_links (백링크) */
  pageLinks: ExtractedPageLink[];
  pageIds: string[];
  /** page_mentions (사람 멘션 알림) */
  userMentions: ExtractedUserMention[];
  userIds: string[];
  /** page_attachments (파일 권한, 고아 정리) */
  fileIds: string[];
  /** 문서 안 모든 blockId (문서 순서) */
  blockIds: string[];
  /** DB-01 인라인 DB 블록(databaseView)이 가리키는 DB 페이지 (문서 순서, 중복 없음). 호스트 복제 시 참조 갱신용 */
  databaseIds: string[];
}

export interface ExtractOptions {
  /** 내부 링크로 볼 절대 URL origin (예: https://libro.sae-a.com). 상대 경로 `/p/<id>`는 항상 내부 */
  origins?: readonly string[];
}

const TEXTBLOCKS = new Set(['paragraph', 'heading', 'codeBlock', 'detailsSummary']);

export function extract(doc: JSONContent, options: ExtractOptions = {}): Extracted {
  const origins = options.origins ?? [];
  const lines: string[] = [];
  const out: Extracted = {
    text: '',
    headings: [],
    pageLinks: [],
    pageIds: [],
    userMentions: [],
    userIds: [],
    fileIds: [],
    blockIds: [],
    databaseIds: [],
  };
  const pageIds = new Set<string>();
  const userIds = new Set<string>();
  const fileIds = new Set<string>();

  const addPage = (pageId: unknown, blockId: string | null, via: ExtractedPageLink['via']) => {
    if (typeof pageId !== 'string' || !pageId) return;
    out.pageLinks.push({ pageId, blockId, via });
    pageIds.add(pageId);
  };

  const inlineText = (node: JSONContent, blockId: string | null): string => {
    let s = '';
    for (const child of node.content ?? []) {
      if (child.type === 'text') {
        s += child.text ?? '';
        for (const m of child.marks ?? []) {
          if (m.type !== 'link' || typeof m.attrs?.href !== 'string') continue;
          const pid = pageIdFromHref(m.attrs.href, origins);
          if (pid) addPage(pid, blockId, 'href');
        }
      } else if (child.type === 'hardBreak') s += ' ';
      else if (child.type === 'mention') {
        const a = child.attrs ?? {};
        s += mentionText(a);
        if (a.kind === 'user' && typeof a.id === 'string' && a.id) {
          out.userMentions.push({ userId: a.id, blockId });
          userIds.add(a.id);
        } else if (a.kind === 'page') addPage(a.id, blockId, 'mention');
      } else if (child.content) s += inlineText(child, blockId);
    }
    return s;
  };

  const walk = (node: JSONContent, parentBlockId: string | null) => {
    const own = typeof node.attrs?.blockId === 'string' ? (node.attrs.blockId as string) : null;
    if (own) out.blockIds.push(own);
    const blockId = own ?? parentBlockId;
    switch (node.type) {
      case 'pageRef':
        addPage(node.attrs?.pageId, blockId, node.attrs?.kind === 'subpage' ? 'subpage' : 'link');
        return;
      case 'databaseView': {
        const id = node.attrs?.databaseId;
        if (typeof id === 'string' && id && !out.databaseIds.includes(id)) out.databaseIds.push(id);
        return;
      }
      case 'bookmark': {
        const url = node.attrs?.url;
        if (typeof url === 'string' && url)
          lines.push(`${clean(url)}${BLOCK_SEPARATOR}${blockId ?? ''}\n`);
        return;
      }
      case 'image':
      case 'file': {
        const id = node.attrs?.fileId;
        if (typeof id === 'string' && id) fileIds.add(id);
        const label =
          node.type === 'image' ? (node.attrs?.caption ?? node.attrs?.alt) : node.attrs?.name;
        if (typeof label === 'string' && label.trim())
          lines.push(`${clean(label)}${BLOCK_SEPARATOR}${blockId ?? ''}\n`);
        return;
      }
    }
    if (node.type && TEXTBLOCKS.has(node.type)) {
      const text = clean(inlineText(node, blockId));
      if (node.type === 'heading')
        out.headings.push({ blockId, level: Number(node.attrs?.level ?? 1), text });
      if (text) lines.push(`${text}${BLOCK_SEPARATOR}${blockId ?? ''}\n`);
      return;
    }
    for (const child of node.content ?? []) walk(child, blockId);
  };

  walk(doc, null);
  out.text = lines.join('');
  out.pageIds = [...pageIds];
  out.userIds = [...userIds];
  out.fileIds = [...fileIds];
  return out;
}

/** 줄바꿈·구분자를 한 줄 텍스트 안에서 쓰지 않게 바꾼다(코드 블록 줄바꿈은 공백) */
// eslint-disable-next-line no-control-regex -- 블록 구분자(U+001F)를 일부러 찾는다
const clean = (s: string) => s.replace(/[\u001F\r\n]+/g, ' ').trim();

/**
 * text_content → 검색용 body_text와 블록 오프셋 표 (05 search_docs.block_offsets).
 * body_text는 구분자를 뺀 블록 글자를 줄바꿈으로 잇고, offsets[i]는 i번째 블록이 시작하는 위치.
 */
export function splitTextContent(text: string): {
  bodyText: string;
  offsets: number[];
  blockIds: string[];
} {
  const offsets: number[] = [];
  const blockIds: string[] = [];
  const parts: string[] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const i = line.lastIndexOf(BLOCK_SEPARATOR);
    const body = i < 0 ? line : line.slice(0, i);
    offsets.push(pos);
    blockIds.push(i < 0 ? '' : line.slice(i + 1));
    parts.push(body);
    pos += body.length + 1;
  }
  return { bodyText: parts.join('\n'), offsets, blockIds };
}
