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
  Put,
  Query,
} from '@nestjs/common';
import {
  AccessMutationResponse,
  AccessRequestAccepted,
  AccessRequestDto,
  ApproveAccessRequestBody,
  CreateAccessRequestBody,
  CreateGrantBody,
  InheritPreviewQuery,
  InheritPreviewResponse,
  PageAccessResponse,
  SetInheritBody,
  UpdateGrantBody,
} from '@libro/shared';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit, WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { AccessService } from './access.service.js';

/** PERM-02~05 (04 §9.2) */
@Controller()
export class AccessController {
  constructor(
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  @Perm('page.read', { page: 'params.id' })
  @Get('pages/:id/access')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PageAccessResponse> {
    return respond(PageAccessResponse, await this.access.access(a, id));
  }

  @Perm('page.share', { page: 'params.id' })
  @WriteLimit('share')
  @Post('pages/:id/grants')
  @HttpCode(200)
  async add(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateGrantBody)) body: CreateGrantBody,
  ): Promise<AccessMutationResponse> {
    return respond(AccessMutationResponse, await this.access.addGrant(a, id, body));
  }

  @Perm('page.share', { page: 'params.id' })
  @WriteLimit('share')
  @Patch('pages/:id/grants/:grantId')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('grantId', ParseUUIDPipe) grantId: string,
    @Body(new ZodPipe(UpdateGrantBody)) body: UpdateGrantBody,
  ): Promise<AccessMutationResponse> {
    return respond(
      AccessMutationResponse,
      await this.access.updateGrant(a, id, grantId, body.role),
    );
  }

  @Perm('page.share', { page: 'params.id' })
  @WriteLimit('share')
  @Delete('pages/:id/grants/:grantId')
  async remove(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('grantId', ParseUUIDPipe) grantId: string,
  ): Promise<AccessMutationResponse> {
    return respond(AccessMutationResponse, await this.access.removeGrant(a, id, grantId));
  }

  @Perm('page.inherit', { page: 'params.id' })
  @WriteLimit('share')
  @Put('pages/:id/inherit')
  async inherit(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(SetInheritBody)) body: SetInheritBody,
  ): Promise<AccessMutationResponse> {
    return respond(AccessMutationResponse, await this.access.setInherit(a, id, body.inherit));
  }

  @Perm('page.inherit', { page: 'params.id' })
  @Get('pages/:id/inherit-preview')
  async inheritPreview(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(InheritPreviewQuery)) q: z.output<typeof InheritPreviewQuery>,
  ): Promise<InheritPreviewResponse> {
    return respond(InheritPreviewResponse, await this.access.inheritPreview(a, id, q.inherit));
  }

  /** PERM-05 존재 여부를 드러내지 않는 같은 응답 (202) */
  @Perm('member')
  @Post('access-requests')
  @HttpCode(202)
  async request(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateAccessRequestBody)) body: CreateAccessRequestBody,
  ): Promise<AccessRequestAccepted> {
    await rateLimit(this.conn.redis, 'access-request', a.userId, 30, 3600);
    await this.access.requestAccess(a, body.pageId.toLowerCase(), body.reason);
    return { accepted: true };
  }

  /** 그 페이지 page.share (서비스, 볼 수 없으면 404) */
  @Perm('member')
  @WriteLimit('share')
  @Post('access-requests/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ApproveAccessRequestBody)) body: ApproveAccessRequestBody,
  ): Promise<AccessRequestDto> {
    return respond(AccessRequestDto, await this.access.decide(a, id, body.role));
  }

  @Perm('member')
  @WriteLimit('share')
  @Post('access-requests/:id/deny')
  @HttpCode(200)
  async deny(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AccessRequestDto> {
    return respond(AccessRequestDto, await this.access.decide(a, id, null));
  }
}
