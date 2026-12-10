import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import {
  CollabTicketBody,
  CollabTicketResponse,
  collabDocumentName,
  RealtimeTicketResponse,
} from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { issueTicket } from '../../common/auth/tickets.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { limitWrite } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';

/** 04 §8.1 · ADR-15 연결 티켓 (60초 1회용) */
@Controller()
export class TicketsController {
  constructor(
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(PermissionService) private readonly perms: PermissionService,
  ) {}

  /** RT-02 이벤트 WS 티켓 → WSS {base}rt?ticket=…&cursor=<seq> */
  @Perm('self')
  @Post('rt/tickets')
  @HttpCode(200)
  async rt(@CurrentActor() a: Actor): Promise<RealtimeTicketResponse> {
    await limitWrite(this.conn.redis, 'rt-ticket', a.userId);
    const t = await issueTicket(this.conn.redis, 'rt', {
      userId: a.userId,
      sessionId: a.sessionId,
      workspaceId: a.workspaceId,
    });
    return respond(RealtimeTicketResponse, {
      ticket: t.ticket,
      expiresAt: t.expiresAt.toISOString(),
    });
  }

  /** COL-01 공동 편집 티켓 (볼 수 없는 페이지면 404) → WSS {base}collab, name=documentName, token=ticket */
  @Perm('page.read', { page: 'body.pageId' })
  @Post('collab/tickets')
  @HttpCode(200)
  async collab(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CollabTicketBody)) body: CollabTicketBody,
  ): Promise<CollabTicketResponse> {
    await limitWrite(this.conn.redis, 'collab-ticket', a.userId);
    const pageId = body.pageId.toLowerCase();
    const edit = await this.perms.can(a, 'page.edit', pageId);
    const t = await issueTicket(this.conn.redis, 'collab', {
      userId: a.userId,
      sessionId: a.sessionId,
      workspaceId: a.workspaceId,
      pageId,
    });
    return respond(CollabTicketResponse, {
      ticket: t.ticket,
      expiresAt: t.expiresAt.toISOString(),
      documentName: collabDocumentName(pageId),
      readOnly: !edit.allowed,
    });
  }
}
