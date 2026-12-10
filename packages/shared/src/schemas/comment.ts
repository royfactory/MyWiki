import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { ResolvedPage } from './page.js';
import { UserRef } from './user.js';
import { PROVISIONAL } from '../defaults/provisional.js';

// CMT-01~03 댓글 계약 (04 §8.5, ADR-08). 인라인 댓글 위치는 문서 밖에 저장한다.

// ── 댓글 본문: 작은 스키마 (굵게·기울임·코드·링크·멘션, 문단·줄바꿈) ─────────

export const COMMENT_MARKS = ['bold', 'italic', 'code', 'link'] as const;
export const COMMENT_TEXT_MAX = 10_000;
/** M2 보안 M-1: 댓글 하나의 사람 멘션 상한 (서로 다른 사람 수, 넘으면 400) */
export const COMMENT_USER_MENTIONS_MAX = PROVISIONAL.commentUserMentionsMax; // D-CMT01

const CommentMark = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bold') }),
  z.object({ type: z.literal('italic') }),
  z.object({ type: z.literal('code') }),
  z.object({ type: z.literal('link'), attrs: z.object({ href: z.string().max(2048) }) }),
]);
const CommentInline = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    text: z.string().min(1).max(COMMENT_TEXT_MAX),
    marks: z.array(CommentMark).max(4).optional(),
  }),
  z.object({
    type: z.literal('mention'),
    attrs: z.object({
      kind: z.enum(['user', 'page']),
      id: z.uuid(),
      label: z.string().max(200).optional(),
    }),
  }),
  z.object({ type: z.literal('hardBreak') }),
]);
const CommentParagraph = z.object({
  type: z.literal('paragraph'),
  content: z.array(CommentInline).max(500).optional(),
});

/** 댓글 본문 JSON (ProseMirror 모양). 서버가 다시 정화한다(링크 href 허용 목록, 길이) */
export const CommentDoc = z.object({
  type: z.literal('doc'),
  content: z.array(CommentParagraph).min(1).max(100),
});
export type CommentDoc = z.infer<typeof CommentDoc>;

/** 링크 허용 목록 (03 BLK-03과 같다): http·https·mailto·내부 경로(`/…`, `#…`) */
export function isAllowedCommentHref(href: string): boolean {
  const v = href.trim();
  if (
    !v ||
    v.length > 2048 ||
    [...v].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
  )
    return false;
  if (v.startsWith('#')) return true;
  if (v.startsWith('/')) return !v.startsWith('//') && !v.startsWith('/\\');
  // shared는 DOM·Node 타입 없이 동작해야 하므로 URL 대신 형식으로 본다
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(v) || /^mailto:[^\s]+$/i.test(v);
}

/** 정화: 허용 안 된 링크 마크를 떼고, 빈 문단을 정리하고, 글자 수를 자른다. 결과와 평문을 돌려준다 */
export function sanitizeCommentDoc(doc: CommentDoc): {
  doc: CommentDoc;
  text: string;
  mentions: { users: string[]; pages: string[] };
} {
  let budget = COMMENT_TEXT_MAX;
  const users = new Set<string>();
  const pages = new Set<string>();
  const lines: string[] = [];
  const content = doc.content.map((p) => {
    const out: NonNullable<z.infer<typeof CommentParagraph>['content']> = [];
    let line = '';
    for (const n of p.content ?? []) {
      if (budget <= 0) break;
      if (n.type === 'text') {
        const text = n.text.slice(0, budget);
        budget -= text.length;
        const marks = (n.marks ?? []).filter(
          (m) => m.type !== 'link' || isAllowedCommentHref(m.attrs.href),
        );
        out.push({ type: 'text', text, ...(marks.length ? { marks } : {}) });
        line += text;
      } else if (n.type === 'mention') {
        (n.attrs.kind === 'user' ? users : pages).add(n.attrs.id.toLowerCase());
        // M2 보안 M-2: 페이지 멘션 label은 저장하지 않는다(볼 수 없는 사람에게 제목이 새지 않게, 표시는 pageRefs·resolve).
        // 사람 멘션 label은 서버가 실제 이름으로 다시 쓴다(L-5)
        if (n.attrs.kind === 'page') {
          out.push({ type: 'mention', attrs: { kind: 'page', id: n.attrs.id.toLowerCase() } });
        } else {
          out.push({ type: 'mention', attrs: { ...n.attrs, id: n.attrs.id.toLowerCase() } });
          line += `@${n.attrs.label ?? ''}`;
        }
      } else {
        out.push(n);
        line += ' ';
      }
    }
    lines.push(line.trim());
    return { type: 'paragraph' as const, ...(out.length ? { content: out } : {}) };
  });
  return {
    doc: { type: 'doc', content },
    text: lines.join('\n').trim(),
    mentions: { users: [...users], pages: [...pages] },
  };
}

// ── 위치 (anchor) ────────────────────────────────────────

/** Yjs RelativePosition (Y.encodeRelativePosition → base64). 서버는 디코드 가능한지만 검증한다 */
export const RelativePositionB64 = z
  .string()
  .min(4)
  .max(1024)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'base64가 아닙니다');

/**
 * 인라인 댓글 위치 (ADR-08): blockId = 범위가 시작하는 블록, start/end = 본문 fragment 기준 Y.RelativePosition(base64),
 * quote = 선택했던 원문(최대 500자, 원문이 지워졌을 때 보여 준다)
 */
export const InlineAnchor = z.object({
  blockId: z.string().min(1).max(64),
  start: RelativePositionB64,
  end: RelativePositionB64,
  quote: z.string().max(500),
});
export type InlineAnchor = z.infer<typeof InlineAnchor>;

export const ThreadKind = z.enum(['inline', 'block', 'page']);
export type ThreadKind = z.infer<typeof ThreadKind>;

// ── DTO ─────────────────────────────────────────────────

/** 댓글 하나. 삭제된 댓글은 body=null, author는 남는다 (답글이 있으면 자리 유지) */
export const CommentDto = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  pageId: z.uuid(),
  author: UserRef.nullable(),
  body: CommentDoc.nullable(),
  bodyText: z.string(),
  editedAt: IsoDateTime.nullable(),
  deletedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  /**
   * M2 보안 M-2: 본문의 페이지 멘션을 받는 사람 권한으로 푼 것 (POST /pages/resolve와 같은 규칙).
   * REST 응답에만 있다 — 이벤트(comment.*)는 여러 사람에게 가므로 없고, 웹은 POST /pages/resolve로 푼다
   */
  pageRefs: z.record(z.string(), ResolvedPage).optional(),
});
export type CommentDto = z.infer<typeof CommentDto>;

export const ThreadDto = z.object({
  id: z.uuid(),
  pageId: z.uuid(),
  kind: ThreadKind,
  /** inline: InlineAnchor, block: {blockId}, page: null */
  anchor: z.union([InlineAnchor, z.object({ blockId: z.string().min(1).max(64) })]).nullable(),
  resolvedAt: IsoDateTime.nullable(),
  resolvedBy: UserRef.nullable(),
  createdBy: UserRef.nullable(),
  createdAt: IsoDateTime,
  lastCommentAt: IsoDateTime,
  /** 시간 순 */
  comments: z.array(CommentDto),
});
export type ThreadDto = z.infer<typeof ThreadDto>;

/** GET /pages/:id/comments?status=open|resolved|all (page.read). 열린 것 먼저, 만든 순 */
export const ThreadListQuery = z.object({
  status: z.enum(['open', 'resolved', 'all']).default('all'),
});
export type ThreadListQuery = z.input<typeof ThreadListQuery>;
export const ThreadListResponse = z.object({ items: z.array(ThreadDto) });
export type ThreadListResponse = z.infer<typeof ThreadListResponse>;

/**
 * POST /pages/:id/comments (comment.create). 새 스레드(kind + anchor/blockId) 또는 답글(threadId).
 * 잠긴 페이지에도 쓸 수 있다(댓글은 잠금 대상이 아님). 보관된 팀스페이스는 view 상한이라 403
 */
export const CreateCommentBody = z.union([
  z.object({ threadId: z.uuid(), body: CommentDoc }),
  z.object({ kind: z.literal('inline'), anchor: InlineAnchor, body: CommentDoc }),
  z.object({ kind: z.literal('block'), blockId: z.string().min(1).max(64), body: CommentDoc }),
  z.object({ kind: z.literal('page'), body: CommentDoc }),
]);
export type CreateCommentBody = z.infer<typeof CreateCommentBody>;

export const CreateCommentResponse = z.object({
  thread: ThreadDto,
  comment: CommentDto,
  seq: z.number().int(),
});
export type CreateCommentResponse = z.infer<typeof CreateCommentResponse>;

/** PATCH /comments/:id — 자기 댓글만 (comment.edit_own), "(편집됨)" */
export const UpdateCommentBody = z.object({ body: CommentDoc });
export type UpdateCommentBody = z.infer<typeof UpdateCommentBody>;

/** PATCH·DELETE /comments/:id 응답. 삭제는 자기 댓글(comment.edit_own) 또는 page full(comment.delete_any) */
export const CommentMutationResponse = z.object({ comment: CommentDto, seq: z.number().int() });
export type CommentMutationResponse = z.infer<typeof CommentMutationResponse>;

/** POST /comment-threads/:id/resolve · /reopen (comment.resolve) */
export const ThreadMutationResponse = z.object({ thread: ThreadDto, seq: z.number().int() });
export type ThreadMutationResponse = z.infer<typeof ThreadMutationResponse>;
