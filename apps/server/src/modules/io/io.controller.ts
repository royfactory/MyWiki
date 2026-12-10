import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  CreateExportBody,
  CreateImportBody,
  CreateImportUploadBody,
  CreateImportUploadResponse,
  ExportDownloadResponse,
  ExportJobDto,
  ExportJobListResponse,
  ImportJobDto,
  ImportJobListResponse,
  IO_LIMITS,
  IoJobListQuery,
} from '@libro/shared';
import type { z } from 'zod';
import type { Actor } from '../../common/auth/context.js';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { IoService } from './io.service.js';

/** IO-01~06 가져오기·내보내기 (04 §8.9, §9.2) */
@Controller()
export class IoController {
  constructor(
    @Inject(IoService) private readonly io: IoService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  private limit(a: Actor) {
    return rateLimit(this.conn.redis, 'io', a.userId, IO_LIMITS.requestsPerHour, 3600);
  }

  /** 올린 사람만 쓰는 uploadId (위치 권한은 POST /imports에서) */
  @Perm('member')
  @Post('imports/uploads')
  async upload(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateImportUploadBody)) body: CreateImportUploadBody,
  ): Promise<CreateImportUploadResponse> {
    await this.limit(a);
    return respond(CreateImportUploadResponse, await this.io.createUpload(a, body));
  }

  /** 서비스: 대상 위치 page.edit/page.import·팀스페이스 루트 생성 권한 (없으면 404/403) */
  @Perm('member')
  @Post('imports')
  @HttpCode(202)
  async createImport(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateImportBody)) body: CreateImportBody,
  ): Promise<ImportJobDto> {
    await this.limit(a);
    return respond(ImportJobDto, await this.io.createImport(a, body));
  }

  @Perm('member')
  @Get('imports')
  async listImports(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(IoJobListQuery)) q: z.output<typeof IoJobListQuery>,
  ): Promise<ImportJobListResponse> {
    return respond(ImportJobListResponse, { items: await this.io.listImports(a, q.limit) });
  }

  /** 만든 사람만 (남의 작업은 404) */
  @Perm('member')
  @Get('imports/:id')
  async getImport(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ImportJobDto> {
    return respond(ImportJobDto, await this.io.getImport(a, id));
  }

  @Perm('member')
  @Post('imports/:id/retry')
  @HttpCode(202)
  async retryImport(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ImportJobDto> {
    await this.limit(a);
    return respond(ImportJobDto, await this.io.retryImport(a, id));
  }

  /** IO-04·05 보기 이상 (page.export). 하위는 worker가 권한으로 거른다 */
  @Perm('page.export', { page: 'body.pageId' })
  @Post('exports')
  @HttpCode(202)
  async createExport(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateExportBody)) body: CreateExportBody,
  ): Promise<ExportJobDto> {
    await this.limit(a);
    return respond(ExportJobDto, await this.io.createExport(a, body));
  }

  @Perm('member')
  @Get('exports')
  async listExports(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(IoJobListQuery)) q: z.output<typeof IoJobListQuery>,
  ): Promise<ExportJobListResponse> {
    return respond(ExportJobListResponse, { items: await this.io.listExports(a, q.limit) });
  }

  @Perm('member')
  @Get('exports/:id')
  async getExport(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ExportJobDto> {
    return respond(ExportJobDto, await this.io.getExport(a, id));
  }

  @Perm('member')
  @Post('exports/:id/retry')
  @HttpCode(202)
  async retryExport(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ExportJobDto> {
    await this.limit(a);
    return respond(ExportJobDto, await this.io.retryExport(a, id));
  }

  /** 만든 사람만, 결과 만료(24시간) 전까지 */
  @Perm('member')
  @Get('exports/:id/download')
  async download(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ExportDownloadResponse> {
    return respond(ExportDownloadResponse, await this.io.download(a, id));
  }
}
