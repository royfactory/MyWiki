import { Body, Controller, Delete, Get, Inject, Param, Put, Query, Res } from '@nestjs/common';
import type { Database } from '@libro/db';
import { AvatarRawQuery, MeDto } from '@libro/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { loadMe } from '../me/me.repo.js';
import { AvatarService } from './avatar.service.js';
import { UserRefs } from './user-refs.js';

/** AUTH-04 아바타 */
@Controller()
export class AvatarController {
  constructor(
    @Inject(AvatarService) private readonly avatars: AvatarService,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  private async me(a: Actor) {
    return respond(
      MeDto,
      (await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u)))!,
    );
  }

  /** 본문 = 이미지 바이트 (image/jpeg|png|webp, 5MB 이하) */
  @Perm('self')
  @Put('me/avatar')
  async put(@CurrentActor() a: Actor, @Body() body: unknown): Promise<MeDto> {
    await rateLimit(this.conn.redis, 'avatar', a.userId, 10, 3600);
    if (!Buffer.isBuffer(body) || body.length === 0) throw new DomainError('FILE_TYPE_NOT_ALLOWED');
    await this.avatars.set(a.userId, body);
    return this.me(a);
  }

  @Perm('self')
  @Delete('me/avatar')
  async remove(@CurrentActor() a: Actor): Promise<MeDto> {
    await this.avatars.clear(a.userId);
    return this.me(a);
  }

  /** 서명된 아바타 경로 → 302 (쿠키·헤더 없이 <img src>) */
  @Public()
  @Get('users/:id/avatar')
  async raw(
    @Param('id') id: string,
    @Query(new ZodPipe(AvatarRawQuery)) q: z.output<typeof AvatarRawQuery>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const to = await this.avatars.raw(id, q);
    reply
      .header('cache-control', 'private, max-age=600')
      .header('referrer-policy', 'no-referrer')
      .redirect(to, 302);
  }
}
