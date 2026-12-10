import { createHash } from 'node:crypto';
import {
  extract,
  getSchema,
  readTitle,
  sanitize,
  SCHEMA_VERSION,
  splitTextContent,
  yDocToJson,
} from '@libro/editor';
import type * as Y from 'yjs';

// 04 §6.3 저장 시 정화·파생 추출 (@libro/editor 스키마 하나를 웹·서버가 같이 쓴다, ADR-03)

export interface ProcessedDocument {
  title: string;
  /** 정화된 ProseMirror JSON */
  contentJson: Record<string, unknown>;
  /** 블록마다 `<글자>\u001F<blockId>\n` (05 §3.3) */
  textContent: string;
  bodyText: string;
  blockOffsets: number[];
  blockIds: string[];
  contentHash: string;
  headings: Array<{ blockId: string; level: number; text: string }>;
  pageLinks: Array<{ targetPageId: string; blockId: string }>;
  userMentions: Array<{ userId: string; blockId: string }>;
  fileIds: string[];
  /** 정화 결과가 원본과 달랐는가 (악성 클라이언트 탐지 로그) */
  sanitized: boolean;
  removed: string[];
}

export interface DocumentProcessor {
  readonly schemaVersion: number;
  process(doc: Y.Doc): ProcessedDocument;
}

const PAGE_ROOT = '__page__';

type Json = { type?: string; attrs?: Record<string, unknown>; content?: Json[] };
/** 표 행 500 · 열 50 넘친 부분을 자른다 (새 객체) */
export function limitTables<T>(doc: T): { doc: T; changed: boolean } {
  let changed = false;
  const walk = (n: Json): Json => {
    if (n.type === 'table' && n.content) {
      const rows = n.content.slice(0, 500).map((r) => {
        if (r.content && r.content.length > 50) {
          changed = true;
          return { ...r, content: r.content.slice(0, 50) };
        }
        return r;
      });
      if (n.content.length > 500) changed = true;
      return { ...n, content: rows };
    }
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  const out = walk(doc as Json) as T;
  return { doc: changed ? out : doc, changed };
}

/** 페이지 멘션의 label을 빈 값으로 (새 객체) */
export function blankPageMentionLabels<T>(doc: T): T {
  const walk = (n: Json): Json => {
    const out: Json = { ...n };
    if (n.type === 'mention' && n.attrs?.kind === 'page' && n.attrs.label)
      out.attrs = { ...n.attrs, label: '' };
    if (n.content) out.content = n.content.map(walk);
    return out;
  };
  return walk(doc as Json) as T;
}

export function createEditorProcessor(
  opts: { origins?: readonly string[] } = {},
): DocumentProcessor {
  const schema = getSchema();
  return {
    schemaVersion: SCHEMA_VERSION,
    process(doc) {
      const raw = yDocToJson(doc);
      const s = sanitize(raw, schema);
      // M2 보안 M-2: 페이지 멘션 label(제목)은 저장·파생 텍스트에 남기지 않는다 (표시는 받는 사람 권한으로 resolve)
      s.doc = blankPageMentionLabels(s.doc);
      // QA B7: 표 상한 (Y.Doc을 거치지 않는 경로 — 템플릿·복제·가져오기도)
      const t = limitTables(s.doc);
      if (t.changed) {
        s.doc = t.doc;
        s.changed = true;
        s.removed = [...s.removed, 'table:limit'];
      }
      const contentJson = s.doc as Record<string, unknown>;
      const title = readTitle(doc)
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 2000);
      const x = extract(s.doc, { origins: opts.origins ?? [] });
      const split = splitTextContent(x.text);
      const key = (a: string, b: string) => `${a}\0${b}`;
      const links = new Map<string, { targetPageId: string; blockId: string }>();
      for (const l of x.pageLinks) {
        const blockId = l.blockId ?? PAGE_ROOT;
        links.set(key(l.pageId, blockId), { targetPageId: l.pageId, blockId });
      }
      const mentions = new Map<string, { userId: string; blockId: string }>();
      for (const m of x.userMentions) {
        const blockId = m.blockId ?? PAGE_ROOT;
        if (/^[0-9a-f-]{36}$/i.test(m.userId))
          mentions.set(key(m.userId, blockId), { userId: m.userId.toLowerCase(), blockId });
      }
      const headings = new Map<string, { blockId: string; level: number; text: string }>();
      for (const hd of x.headings)
        if (hd.blockId && !headings.has(hd.blockId))
          headings.set(hd.blockId, {
            blockId: hd.blockId,
            level: hd.level,
            text: hd.text.slice(0, 500),
          });
      return {
        title,
        contentJson,
        textContent: x.text,
        bodyText: split.bodyText,
        blockOffsets: split.offsets,
        blockIds: split.blockIds,
        contentHash: createHash('sha256')
          .update(title)
          .update('\0')
          .update(JSON.stringify(contentJson))
          .digest('hex'),
        headings: [...headings.values()],
        pageLinks: [...links.values()],
        userMentions: [...mentions.values()],
        fileIds: x.fileIds.filter((f) => /^[0-9a-f-]{36}$/i.test(f)).map((f) => f.toLowerCase()),
        sanitized: s.changed,
        removed: s.removed,
      };
    },
  };
}
