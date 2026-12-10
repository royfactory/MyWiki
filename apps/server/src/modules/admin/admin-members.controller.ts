import {
  Body,
  Controller,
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
  AdminMemberListQuery,
  AdminMemberListResponse,
  AdminMemberResponse,
  OwnershipTransferBody,
  OwnershipTransferResponse,
  TransferPrivateBody,
  TransferPrivateResponse,
  UpdateAdminMemberBody,
} from '@libro/shared';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { AdminMembersService } from './admin-members.service.js';

/** ADM-01 멤버 관리 (관리자·소유자. 관리자 지정·해제·소유권 이전은 소유자만) */
@Controller('admin')
export class AdminMembersController {
  constructor(
    @Inject(AdminMembersService) private readonly members: AdminMembersService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  private limit(a: Actor) {
    return rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
  }

  @Perm('workspace.manage')
  @Get('members')
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(AdminMemberListQuery)) q: z.output<typeof AdminMemberListQuery>,
  ): Promise<AdminMemberListResponse> {
    return respond(AdminMemberListResponse, await this.members.list(a, q));
  }

  @Perm('workspace.manage')
  @Patch('members/:id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateAdminMemberBody)) body: UpdateAdminMemberBody,
  ): Promise<AdminMemberResponse> {
    await this.limit(a);
    return respond(AdminMemberResponse, { member: await this.members.update(a, id, body) });
  }

  @Perm('workspace.manage')
  @Post('members/:id/transfer-private')
  @HttpCode(200)
  async transferPrivate(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(TransferPrivateBody)) body: TransferPrivateBody,
  ): Promise<TransferPrivateResponse> {
    await this.limit(a);
    return respond(
      TransferPrivateResponse,
      await this.members.transferPrivate(a, id, body.toUserId),
    );
  }

  @Perm('workspace.manage_admins')
  @Post('ownership-transfer')
  @HttpCode(200)
  async transferOwnership(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(OwnershipTransferBody)) body: OwnershipTransferBody,
  ): Promise<OwnershipTransferResponse> {
    await this.limit(a);
    return respond(
      OwnershipTransferResponse,
      await this.members.transferOwnership(a, body.toUserId),
    );
  }
}
