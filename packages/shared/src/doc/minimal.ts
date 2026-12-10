import { z } from 'zod';

// 최소 본문 노드 (paragraph, heading, text). `@libro/editor` 스키마가 준비되기 전까지
// 시드·기본 텍스트 추출에서만 쓴다. 실제 편집기 스키마의 부분집합이다(같은 이름·속성).

export interface MinimalText {
  type: 'text';
  text: string;
}
export interface MinimalParagraph {
  type: 'paragraph';
  attrs?: { blockId?: string };
  content?: MinimalText[];
}
export interface MinimalHeading {
  type: 'heading';
  attrs: { level: 1 | 2 | 3; blockId?: string };
  content?: MinimalText[];
}
export type MinimalBlock = MinimalParagraph | MinimalHeading;
export interface MinimalDoc {
  type: 'doc';
  content: MinimalBlock[];
}

const Text = z.object({ type: z.literal('text'), text: z.string().min(1) });
export const MinimalDocSchema: z.ZodType<MinimalDoc> = z.object({
  type: z.literal('doc'),
  content: z.array(
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('paragraph'),
        attrs: z.object({ blockId: z.string().optional() }).optional(),
        content: z.array(Text).optional(),
      }),
      z.object({
        type: z.literal('heading'),
        attrs: z.object({
          level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
          blockId: z.string().optional(),
        }),
        content: z.array(Text).optional(),
      }),
    ]),
  ),
});

export const EMPTY_DOC: MinimalDoc = { type: 'doc', content: [] };

/** 블록 구분 문자 (05 §3.3 text_content: 블록마다 `<블록 글자>\u001F<blockId>\n`, @libro/editor extract와 같다) */
export const BLOCK_SEPARATOR = '\u001F';

/**
 * ProseMirror JSON에서 텍스트만 뽑는다 (글자가 있는 블록마다 `<글자>\u001F<blockId>\n`).
 * 서버 저장 경로는 @libro/editor extract()를 쓴다. 이 함수는 editor를 쓸 수 없는 곳(db 시드)용
 */
export function extractTextContent(doc: unknown): string {
  const out: string[] = [];
  const textOf = (n: unknown): string => {
    if (!n || typeof n !== 'object') return '';
    const node = n as { type?: string; text?: string; content?: unknown[] };
    if (node.type === 'text') return node.text ?? '';
    return (node.content ?? []).map(textOf).join('');
  };
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const node = n as { type?: string; attrs?: { blockId?: unknown }; content?: unknown[] };
    if (node.type === 'paragraph' || node.type === 'heading') {
      const bid = typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : '';
      const text = textOf(node)
        // eslint-disable-next-line no-control-regex -- 블록 구분자(U+001F)를 일부러 지운다
        .replace(/[\u001F\r\n]+/g, ' ')
        .trim();
      if (text) out.push(`${text}${BLOCK_SEPARATOR}${bid}\n`);
      return;
    }
    for (const c of node.content ?? []) walk(c);
  };
  walk(doc);
  return out.join('');
}

/** text_content → 검색용 body_text·블록 오프셋 (05 search_docs, editor splitTextContent와 같다) */
export function splitText(text: string): {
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

/** text_content → body_text */
export const textContentToBody = (text: string) => splitText(text).bodyText;
