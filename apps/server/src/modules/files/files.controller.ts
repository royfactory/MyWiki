import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  HttpCode,
} from '@nestjs/common';
import {
  CompleteUploadResponse,
  CreateUploadBody,
  type FileDto,
  CreateUploadResponse,
  FileRawQuery,
  FileUrlQuery,
  FileUrlResponse,
} from '@libro/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { FilesService } from './files.service.js';

/** FILE-01~03 (04 §8.8) */
@Controller('files')
export class FilesController {
  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  /** FILE-01 업로드는 그 페이지 page.edit */
  @Perm('page.edit', { page: 'body.pageId' })
  @Post('uploads')
  async createUpload(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateUploadBody)) body: CreateUploadBody,
  ): Promise<CreateUploadResponse> {
    await rateLimit(this.conn.redis, 'file-upload', a.userId, 60, 60);
    return respond(CreateUploadResponse, await this.files.createUpload(a, body));
  }

  /** 올린 사람만 (남의 파일은 404, 서비스) */
  @Perm('member')
  @Post(':id/complete')
  @HttpCode(200)
  async complete(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FileDto> {
    return respond(CompleteUploadResponse, await this.files.complete(a, id));
  }

  /** FILE-03 첨부가 속한 페이지 page.read (서비스) → 서명 raw 경로 */
  @Perm('member')
  @Get(':id/url')
  async url(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(FileUrlQuery)) q: z.output<typeof FileUrlQuery>,
  ): Promise<FileUrlResponse> {
    await rateLimit(this.conn.redis, 'file-url', a.userId, 600, 60);
    return respond(FileUrlResponse, await this.files.url(a, id, q.variant, q.disposition));
  }

  /** 서명(HMAC, 5분)으로만 연다 → 302 S3 서명 URL. 쿠키·헤더 없이 <img src>에 쓴다 */
  @Public()
  @Get(':id/raw')
  async raw(
    @Param('id') id: string,
    @Query(new ZodPipe(FileRawQuery)) q: z.output<typeof FileRawQuery>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const to = await this.files.raw(id, q);
    reply
      .header('cache-control', 'private, max-age=60')
      .header('referrer-policy', 'no-referrer')
      .redirect(to, 302);
  }
}
