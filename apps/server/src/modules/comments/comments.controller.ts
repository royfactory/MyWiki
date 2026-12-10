import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  CommentMutationResponse,
  CreateCommentBody,
  CreateCommentResponse,
  ThreadListQuery,
  ThreadListResponse,
  ThreadMutationResponse,
  UpdateCommentBody,
} from '@libro/shared';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CommentsService } from './comments.service.js';

/** CMT-01~03 (04 §9.2) */
@Controller()
export class CommentsController {
  constructor(
    @Inject(CommentsService) private readonly comments: CommentsService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  @Perm('page.read', { page: 'params.id' })
  @Get('pages/:id/comments')
  async list(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(ThreadListQuery)) q: z.output<typeof ThreadListQuery>,
  ): Promise<ThreadListResponse> {
    return respond(ThreadListResponse, { items: await this.comments.list(a, id, q.status) });
  }

  @Perm('comment.create', { page: 'params.id' })
  @Post('pages/:id/comments')
  async create(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateCommentBody)) body: CreateCommentBody,
  ): Promise<CreateCommentResponse> {
    await rateLimit(this.conn.redis, 'comment', a.userId, 30, 60);
    return respond(CreateCommentResponse, await this.comments.create(a, id, body));
  }

  /** 자기 댓글만 (서비스: 페이지 page.read → 404, 남의 댓글 403, comment.edit_own) */
  @Perm('member')
  @Patch('comments/:id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateCommentBody)) body: UpdateCommentBody,
  ): Promise<CommentMutationResponse> {
    // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
    await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
    return respond(CommentMutationResponse, await this.comments.update(a, id, body.body));
  }

  /** 자기 댓글(comment.edit_own) 또는 page full(comment.delete_any) — 서비스 */
  @Perm('member')
  @Delete('comments/:id')
  async remove(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CommentMutationResponse> {
    // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
    await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
    return respond(CommentMutationResponse, await this.comments.remove(a, id));
  }

  /** comment.resolve (서비스: 스레드의 페이지 기준) */
  @Perm('member')
  @Post('comment-threads/:id/resolve')
  @HttpCode(200)
  async resolve(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ThreadMutationResponse> {
    // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
    await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
    return respond(ThreadMutationResponse, await this.comments.setResolved(a, id, true));
  }

  @Perm('member')
  @Post('comment-threads/:id/reopen')
  @HttpCode(200)
  async reopen(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ThreadMutationResponse> {
    // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
    await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
    return respond(ThreadMutationResponse, await this.comments.setResolved(a, id, false));
  }
}
