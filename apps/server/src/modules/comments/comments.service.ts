import { Inject, Injectable } from '@nestjs/common';
import type { Database, DbOrTx } from '@libro/db';
import {
  COMMENT_USER_MENTIONS_MAX,
  sanitizeCommentDoc,
  type CommentDoc,
  type CommentDto,
  type CommentMutationResponse,
  type CreateCommentBody,
  type CreateCommentResponse,
  type ThreadDto,
  type ThreadKind,
  type ThreadMutationResponse,
  PROVISIONAL,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as Y from 'yjs';
import type { Actor } from '../../common/auth/context.js';
import { iso, isoOrNull } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { resolvePages } from '../../common/permission/resolve-pages.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { Publisher, type EventBuffer } from '../../realtime/publisher/publisher.js';
import { autoFollow, snippetOf } from '../notifications/notify.js';
import { UserRefs } from '../users/user-refs.js';

/** 같은 스레드 해결 알림 간격 (M2 보안 L-1) */
const RESOLVE_NOTIFY_SEC = PROVISIONAL.resolveNotifySec; // D-CMT01

type ThreadRow = {
  id: string;
  workspace_id: string;
  page_id: string;
  kind: ThreadKind;
  anchor: ThreadDto['anchor'];
  resolved_at: Date | string | null;
  resolved_by: string | null;
  created_by: string | null;
  created_at: Date | string;
  last_comment_at: Date | string;
};
type CommentRow = {
  id: string;
  thread_id: string;
  page_id: string;
  author_id: string | null;
  body: CommentDoc;
  body_text: string;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
  created_at: Date | string;
};

const EMPTY_BODY: CommentDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

/** CMT-01 anchor 검증: start·end가 Yjs RelativePosition으로 디코드되어야 한다 (내용 위치 계산은 클라이언트) */
function assertRelativePosition(b64: string) {
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  let ok: boolean;
  try {
    const rp = Y.decodeRelativePosition(bytes);
    const again = Y.encodeRelativePosition(rp);
    // 다시 인코딩해도 같아야 하고, 항목(또는 타입)을 가리켜야 한다. 막 입력한(아직 저장 전) 글자도 가리킬 수 있어
    // 문서에 있는지까지는 보지 않는다 — 풀리지 않으면 클라이언트가 "원문이 삭제됨"으로 보여 준다(ADR-08)
    ok =
      Buffer.from(again).equals(Buffer.from(bytes)) &&
      ((rp.item !== null && rp.item.client > 0) ||
        (rp.type !== null && rp.type.client > 0) ||
        rp.tname === 'default');
  } catch {
    ok = false;
  }
  if (!ok) throw new DomainError('VALIDATION_FAILED', '댓글 위치(anchor)가 올바르지 않습니다');
}

/** CMT-01~03 (04 §8.5) */
@Injectable()
export class CommentsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(Publisher) private readonly publisher: Publisher,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  /** M2 보안 M-2: 받는 사람 권한으로 본문의 페이지 멘션을 푼다 (REST 응답 전용) */
  async withPageRefs<T extends CommentDto>(a: Actor, comments: T[]): Promise<T[]> {
    const ids = new Set<string>();
    const of = (c: CommentDto) =>
      (c.body?.content ?? []).flatMap((p) =>
        (p.content ?? []).flatMap((n) =>
          n.type === 'mention' && n.attrs.kind === 'page' ? [n.attrs.id] : [],
        ),
      );
    for (const c of comments) for (const id of of(c)) ids.add(id);
    if (!ids.size) return comments.map((c) => ({ ...c, pageRefs: {} }));
    const resolved = new Map(
      (await resolvePages(this.db, this.perms, a, [...ids])).map((r) => [r.id, r]),
    );
    return comments.map((c) => ({
      ...c,
      pageRefs: Object.fromEntries(of(c).map((id) => [id, resolved.get(id.toLowerCase())!])),
    }));
  }

  async withThreadRefs(a: Actor, threads: ThreadDto[]): Promise<ThreadDto[]> {
    const all = await this.withPageRefs(
      a,
      threads.flatMap((t) => t.comments),
    );
    const byId = new Map(all.map((c) => [c.id, c]));
    return threads.map((t) => ({ ...t, comments: t.comments.map((c) => byId.get(c.id)!) }));
  }

  private async threadRows(
    db: DbOrTx,
    ws: string,
    where: ReturnType<typeof sql>,
  ): Promise<ThreadRow[]> {
    return (
      await db.execute<ThreadRow>(
        sql`SELECT * FROM comment_threads WHERE workspace_id = ${ws} AND ${where}`,
      )
    ).rows;
  }

  /** 스레드·댓글 DTO (작성자 UserRef 포함) */
  async toDtos(db: DbOrTx, ws: string, threads: ThreadRow[]): Promise<ThreadDto[]> {
    if (!threads.length) return [];
    const ids = threads.map((t) => t.id);
    const { rows: comments } = await db.execute<CommentRow>(sql`
      SELECT * FROM comments WHERE workspace_id = ${ws} AND thread_id = ANY(${`{${ids.join(',')}}`}::uuid[]) ORDER BY created_at, id`);
    const refs = await this.users.load(ws, [
      ...threads.flatMap((t) => [t.created_by, t.resolved_by]),
      ...comments.map((c) => c.author_id),
    ]);
    const byThread = new Map<string, CommentDto[]>();
    for (const c of comments)
      byThread.set(c.thread_id, [...(byThread.get(c.thread_id) ?? []), this.commentDto(c, refs)]);
    return threads.map((t) => ({
      id: t.id,
      pageId: t.page_id,
      kind: t.kind,
      anchor: t.kind === 'page' ? null : t.anchor,
      resolvedAt: isoOrNull(t.resolved_at),
      resolvedBy: t.resolved_by ? (refs.get(t.resolved_by) ?? null) : null,
      createdBy: t.created_by ? (refs.get(t.created_by) ?? null) : null,
      createdAt: iso(t.created_at),
      lastCommentAt: iso(t.last_comment_at),
      comments: byThread.get(t.id) ?? [],
    }));
  }

  private commentDto(c: CommentRow, refs: Map<string, CommentDto['author'] & object>): CommentDto {
    const deleted = !!c.deleted_at;
    return {
      id: c.id,
      threadId: c.thread_id,
      pageId: c.page_id,
      author: c.author_id ? (refs.get(c.author_id) ?? null) : null,
      body: deleted ? null : c.body,
      bodyText: deleted ? '' : c.body_text,
      editedAt: isoOrNull(c.edited_at),
      deletedAt: isoOrNull(c.deleted_at),
      createdAt: iso(c.created_at),
    };
  }

  async list(a: Actor, pageId: string, status: 'open' | 'resolved' | 'all'): Promise<ThreadDto[]> {
    const filter =
      status === 'open'
        ? sql`AND resolved_at IS NULL`
        : status === 'resolved'
          ? sql`AND resolved_at IS NOT NULL`
          : sql``;
    const threads = await this.threadRows(
      this.db,
      a.workspaceId,
      sql`page_id = ${pageId} ${filter} ORDER BY (resolved_at IS NOT NULL), created_at LIMIT 500`,
    );
    return this.withThreadRefs(a, await this.toDtos(this.db, a.workspaceId, threads));
  }

  /** 열린 스레드의 댓글 글자를 search_docs.comment_text로 (SRCH, 05 §3.5) */
  private async refreshSearch(tx: DbOrTx, ws: string, pageId: string) {
    await tx.execute(sql`
      UPDATE search_docs SET comment_text = COALESCE((
        SELECT left(string_agg(c.body_text, E'\n' ORDER BY c.created_at), 200000) FROM comments c JOIN comment_threads t ON t.id = c.thread_id
         WHERE t.page_id = ${pageId} AND t.resolved_at IS NULL AND c.deleted_at IS NULL), '')
       WHERE page_id = ${pageId} AND workspace_id = ${ws}`);
  }

  /**
   * M2 보안: 사람 멘션은 서로 다른 사람 20명까지(M-1), label은 실제 이름으로 다시 쓴다(L-5, 없는 사람은 빈 값).
   * 페이지 멘션 label은 정화에서 지운다(M-2)
   */
  private async clean(ws: string, body: CommentDoc) {
    const userIds = new Set<string>();
    for (const p of body.content)
      for (const n of p.content ?? [])
        if (n.type === 'mention' && n.attrs.kind === 'user') userIds.add(n.attrs.id.toLowerCase());
    if (userIds.size > COMMENT_USER_MENTIONS_MAX)
      throw new DomainError(
        'VALIDATION_FAILED',
        `사람 멘션은 ${COMMENT_USER_MENTIONS_MAX}명까지입니다`,
      );
    const names = await this.users.load(ws, [...userIds]);
    const relabeled: CommentDoc = {
      ...body,
      content: body.content.map((p) => ({
        ...p,
        ...(p.content
          ? {
              content: p.content.map((n) =>
                n.type === 'mention' && n.attrs.kind === 'user'
                  ? {
                      ...n,
                      attrs: { ...n.attrs, label: names.get(n.attrs.id.toLowerCase())?.name ?? '' },
                    }
                  : n,
              ),
            }
          : {}),
      })),
    };
    const s = sanitizeCommentDoc(relabeled);
    if (!s.text && !s.mentions.users.length && !s.mentions.pages.length)
      throw new DomainError('VALIDATION_FAILED', '빈 댓글입니다');
    return s;
  }

  private notify(
    ev: EventBuffer,
    ws: string,
    commentId: string,
    actorId: string,
    event: 'comment' | 'resolved',
    mentions: string[] = [],
  ) {
    ev.job(ws, 'notify.comment', { commentId, actorId, event, mentions });
  }

  /** CMT-01·02·03 새 스레드 또는 답글 (comment.create, 가드). 답글은 그 스레드가 이 페이지 것이어야 한다 */
  async create(a: Actor, pageId: string, body: CreateCommentBody): Promise<CreateCommentResponse> {
    const ws = a.workspaceId;
    const s = await this.clean(ws, body.body);
    if ('kind' in body && body.kind === 'inline') {
      assertRelativePosition(body.anchor.start);
      assertRelativePosition(body.anchor.end);
    }
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      let threadId: string;
      let isNew = false;
      if ('threadId' in body) {
        const [t] = await this.threadRows(
          tx,
          ws,
          sql`id = ${body.threadId} AND page_id = ${pageId} FOR UPDATE`,
        );
        if (!t) throw new DomainError('NOT_FOUND');
        threadId = t.id;
      } else {
        threadId = uuidv7();
        isNew = true;
        const anchor =
          body.kind === 'inline'
            ? body.anchor
            : body.kind === 'block'
              ? { blockId: body.blockId }
              : null;
        await tx.execute(sql`
          INSERT INTO comment_threads (id, workspace_id, page_id, kind, anchor, created_by)
          VALUES (${threadId}, ${ws}, ${pageId}, ${body.kind}, ${anchor ? JSON.stringify(anchor) : null}::jsonb, ${a.userId})`);
      }
      const commentId = uuidv7();
      await tx.execute(sql`
        INSERT INTO comments (id, thread_id, workspace_id, page_id, author_id, body, body_text)
        VALUES (${commentId}, ${threadId}, ${ws}, ${pageId}, ${a.userId}, ${JSON.stringify(s.doc)}::jsonb, ${s.text})`);
      await tx.execute(
        sql`UPDATE comment_threads SET last_comment_at = now() WHERE workspace_id = ${ws} AND id = ${threadId}`,
      );
      await autoFollow(tx, ws, pageId, [a.userId], 'commented');
      await this.refreshSearch(tx, ws, pageId);
      const [thread] = await this.toDtos(
        tx,
        ws,
        await this.threadRows(tx, ws, sql`id = ${threadId}`),
      );
      const comment = thread!.comments.find((c) => c.id === commentId)!;
      ev.emit(
        ws,
        'comment.created',
        { kind: 'subscribers', pageIds: [pageId] },
        {
          pageId,
          threadId,
          comment,
          ...(isNew ? { thread: thread! } : {}),
        },
      );
      this.notify(ev, ws, commentId, a.userId, 'comment', s.mentions.users);
      return { thread: thread!, comment };
    });
    const [thread] = await this.withThreadRefs(a, [result.thread]);
    const comment = thread!.comments.find((c) => c.id === result.comment.id)!;
    return { thread: thread!, comment, seq: events[0]!.seq };
  }

  private async loadComment(a: Actor, id: string) {
    const { rows } = await this.db.execute<CommentRow>(
      sql`SELECT * FROM comments WHERE workspace_id = ${a.workspaceId} AND id = ${id}`,
    );
    const c = rows[0];
    // 페이지를 볼 수 없으면 댓글 존재도 숨긴다
    if (!c || !(await this.perms.can(a, 'page.read', c.page_id)).allowed)
      throw new DomainError('NOT_FOUND');
    return c;
  }

  /** 자기 댓글 편집 (comment.edit_own) */
  async update(a: Actor, id: string, body: CommentDoc): Promise<CommentMutationResponse> {
    const c = await this.loadComment(a, id);
    if (c.author_id !== a.userId || c.deleted_at) throw new DomainError('FORBIDDEN');
    await this.perms.assert(a, 'comment.edit_own', c.page_id);
    const s = await this.clean(a.workspaceId, body);
    return this.mutate(a, c, 'comment.updated', async (tx) => {
      await tx.execute(
        sql`UPDATE comments SET body = ${JSON.stringify(s.doc)}::jsonb, body_text = ${s.text}, edited_at = now() WHERE workspace_id = ${a.workspaceId} AND id = ${id}`,
      );
      // M2 보안 L-2: 이 댓글로 만든 알림 요약도 고친다
      await tx.execute(sql`
        UPDATE notifications SET data = jsonb_set(data, '{snippet}', to_jsonb(${snippetOf(s.text)}::text))
         WHERE workspace_id = ${a.workspaceId} AND comment_id = ${id} AND data ? 'snippet'`);
    });
  }

  /** 자기 댓글(comment.edit_own) 또는 페이지 full(comment.delete_any)이 지운다. 자리는 남는다 */
  async remove(a: Actor, id: string): Promise<CommentMutationResponse> {
    const c = await this.loadComment(a, id);
    if (c.deleted_at) throw new DomainError('NOT_FOUND');
    if (c.author_id === a.userId) await this.perms.assert(a, 'comment.edit_own', c.page_id);
    else await this.perms.assert(a, 'comment.delete_any', c.page_id);
    return this.mutate(a, c, 'comment.deleted', async (tx) => {
      await tx.execute(
        sql`UPDATE comments SET deleted_at = now(), body = ${JSON.stringify(EMPTY_BODY)}::jsonb, body_text = '' WHERE workspace_id = ${a.workspaceId} AND id = ${id}`,
      );
      // M2 보안 L-2: 지운 댓글의 알림 요약을 지운다 (이메일은 보내기 직전에 한 번 더 본다)
      await tx.execute(sql`
        UPDATE notifications SET data = data - 'snippet'
         WHERE workspace_id = ${a.workspaceId} AND comment_id = ${id} AND data ? 'snippet'`);
    });
  }

  private async mutate(
    a: Actor,
    c: CommentRow,
    type: 'comment.updated' | 'comment.deleted',
    fn: (tx: DbOrTx) => Promise<void>,
  ): Promise<CommentMutationResponse> {
    const ws = a.workspaceId;
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      await fn(tx);
      await this.refreshSearch(tx, ws, c.page_id);
      const [thread] = await this.toDtos(
        tx,
        ws,
        await this.threadRows(tx, ws, sql`id = ${c.thread_id}`),
      );
      const comment = thread!.comments.find((x) => x.id === c.id)!;
      ev.emit(
        ws,
        type,
        { kind: 'subscribers', pageIds: [c.page_id] },
        { pageId: c.page_id, threadId: c.thread_id, comment },
      );
      return comment;
    });
    const [comment] = await this.withPageRefs(a, [result]);
    return { comment: comment!, seq: events[0]!.seq };
  }

  /** CMT-03 해결·다시 열기 (comment.resolve). 해결하면 팔로워에게 알림 */
  async setResolved(
    a: Actor,
    threadId: string,
    resolved: boolean,
  ): Promise<ThreadMutationResponse> {
    const ws = a.workspaceId;
    const [t] = await this.threadRows(this.db, ws, sql`id = ${threadId}`);
    if (!t || !(await this.perms.can(a, 'page.read', t.page_id)).allowed)
      throw new DomainError('NOT_FOUND');
    await this.perms.assert(a, 'comment.resolve', t.page_id);
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(
        resolved
          ? sql`UPDATE comment_threads SET resolved_at = COALESCE(resolved_at, now()), resolved_by = COALESCE(resolved_by, ${a.userId}::uuid) WHERE workspace_id = ${ws} AND id = ${threadId}`
          : sql`UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE workspace_id = ${ws} AND id = ${threadId}`,
      );
      await this.refreshSearch(tx, ws, t.page_id);
      const [thread] = await this.toDtos(
        tx,
        ws,
        await this.threadRows(tx, ws, sql`id = ${threadId}`),
      );
      ev.emit(
        ws,
        resolved ? 'thread.resolved' : 'thread.reopened',
        { kind: 'subscribers', pageIds: [t.page_id] },
        { pageId: t.page_id, thread: thread! },
      );
      if (resolved) {
        const last = thread!.comments.filter((c) => !c.deletedAt).at(-1) ?? thread!.comments.at(-1);
        // M2 보안 L-1: 같은 스레드의 해결 알림은 10분에 한 번 (해결·다시 열기 반복)
        if (
          last &&
          (await this.conn.redis.set(
            `noti:resolved:${threadId}`,
            '1',
            'EX',
            RESOLVE_NOTIFY_SEC,
            'NX',
          )) === 'OK'
        )
          this.notify(ev, ws, last.id, a.userId, 'resolved');
      }
      return thread!;
    });
    const [thread] = await this.withThreadRefs(a, [result]);
    return { thread: thread!, seq: events[0]!.seq };
  }
}
