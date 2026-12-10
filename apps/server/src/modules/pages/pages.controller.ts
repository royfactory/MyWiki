import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  Breadcrumb,
  CreatePageBody,
  CreatePageResponse,
  DuplicatePageBody,
  DuplicatePageResponse,
  MoveBlocksBody,
  MoveBlocksResponse,
  MovePageBody,
  MovePageResponse,
  MovePreviewQuery,
  MovePreviewResponse,
  PageDto,
  PageInfo,
  TrashPageResponse,
  UpdatePageBody,
  UpdatePageResponse,
} from '@libro/shared';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { idempotent } from '../../common/idempotency.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { PagesService } from './pages.service.js';

const uuid = new ParseUUIDPipe({ version: undefined });

/** PAGE-01~07 (04 §9.2). 제목·본문은 collab, 나머지 메타는 여기 */
@Controller('pages')
export class PagesController {
  constructor(
    @Inject(PagesService) private readonly pages: PagesService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  /** PAGE-01 위치별 권한은 서비스가 확인한다 (부모 page.create_child · 팀스페이스 멤버 · 개인 공간) */
  @Perm('member')
  @Post()
  async create(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreatePageBody)) body: z.output<typeof CreatePageBody>,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<CreatePageResponse> {
    return respond(
      CreatePageResponse,
      await idempotent(this.conn.redis, a.userId, 'page.create', key, body, () =>
        this.pages.create(a, body),
      ),
    );
  }

  @Perm('page.read', { page: 'params.id' })
  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', uuid) id: string): Promise<PageDto> {
    return respond(PageDto, await this.pages.get(a, id));
  }

  /** PAGE-02·05 잠금은 page.lock, 나머지는 page.edit — 본문에 따라 달라 서비스가 확인한다 */
  @Perm('page.read', { page: 'params.id' })
  @Patch(':id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(UpdatePageBody)) body: UpdatePageBody,
  ): Promise<UpdatePageResponse> {
    return respond(UpdatePageResponse, await this.pages.update(a, id, body));
  }

  /** VER-04 휴지통으로 (하위 포함) */
  @Perm('page.trash', { page: 'params.id' })
  @Delete(':id')
  async trash(@CurrentActor() a: Actor, @Param('id', uuid) id: string): Promise<TrashPageResponse> {
    return respond(TrashPageResponse, await this.pages.trash(a, id));
  }

  /** PAGE-04 페이지 full + 원래·새 부모 edit (서비스) */
  @Perm('page.move', { page: 'params.id' })
  @Post(':id/move')
  @HttpCode(200)
  async move(
    @CurrentActor() a: Actor,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(MovePageBody)) body: z.output<typeof MovePageBody>,
  ): Promise<MovePageResponse> {
    return respond(MovePageResponse, await this.pages.move(a, id, body));
  }

  @Perm('page.move', { page: 'params.id' })
  @Get(':id/move-preview')
  async movePreview(
    @CurrentActor() a: Actor,
    @Param('id', uuid) id: string,
    @Query(new ZodPipe(MovePreviewQuery)) q: z.output<typeof MovePreviewQuery>,
  ): Promise<MovePreviewResponse> {
    return respond(MovePreviewResponse, await this.pages.movePreview(a, id, q));
  }

  /** PAGE-05 원본 page.read + 대상 위치 생성 권한(서비스). 500페이지 초과는 worker */
  @Perm('page.read', { page: 'params.id' })
  @Post(':id/duplicate')
  @HttpCode(200)
  async duplicate(
    @CurrentActor() a: Actor,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(DuplicatePageBody)) body: z.output<typeof DuplicatePageBody>,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<DuplicatePageResponse> {
    return respond(
      DuplicatePageResponse,
      await idempotent(this.conn.redis, a.userId, `page.duplicate:${id}`, key, body, () =>
        this.pages.duplicate(a, id, body),
      ),
    );
  }

  @Perm('page.read', { page: 'params.id' })
  @Get(':id/breadcrumb')
  async breadcrumb(@CurrentActor() a: Actor, @Param('id', uuid) id: string): Promise<Breadcrumb> {
    return respond(Breadcrumb, await this.pages.breadcrumbOf(a, id));
  }

  @Perm('page.read', { page: 'params.id' })
  @Get(':id/info')
  async info(@CurrentActor() a: Actor, @Param('id', uuid) id: string): Promise<PageInfo> {
    return respond(PageInfo, await this.pages.info(a, id));
  }

  /** PAGE-07 최근 방문 기록 */
  @Perm('page.read', { page: 'params.id' })
  @Post(':id/visit')
  @HttpCode(204)
  async visit(@CurrentActor() a: Actor, @Param('id', uuid) id: string): Promise<void> {
    await this.pages.visit(a, id);
  }

  /** BLK-06 원본 page.edit(가드) + 대상 page.edit(서비스) → collab 내부 명령 */
  @Perm('page.edit', { page: 'params.id' })
  @Post(':id/blocks/move-to')
  @HttpCode(200)
  async moveBlocks(
    @CurrentActor() a: Actor,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(MoveBlocksBody)) body: MoveBlocksBody,
  ): Promise<MoveBlocksResponse> {
    return respond(MoveBlocksResponse, await this.pages.moveBlocks(a, id, body));
  }
}
