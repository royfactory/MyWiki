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
  Res,
} from '@nestjs/common';
import {
  BulkRowsBody,
  BulkRowsResponse,
  ConvertPreviewQuery,
  ConvertPreviewResponse,
  ConvertPropertyBody,
  CreateDatabaseBody,
  CreateDatabaseResponse,
  CreatePropertyBody,
  CreateRowBody,
  CreateRowTemplateBody,
  CreateViewBody,
  CsvAppendBody,
  CsvExportQuery,
  CsvImportBody,
  CsvImportResponse,
  CsvPreviewResponse,
  DatabaseDto,
  DeletedPropertiesResponse,
  JobAccepted,
  MoveRowBody,
  PropertyMutationResponse,
  QueryDatabaseBody,
  QueryDatabaseResponse,
  RowMutationResponse,
  RowTemplateDto,
  RowTemplateListResponse,
  UpdatePropertyBody,
  UpdateRowTemplateBody,
  UpdateRowValuesBody,
  UpdateViewBody,
  ViewMutationResponse,
  ViewOrderBody,
  RowDetailResponse,
} from '@libro/shared';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { limitWrite, WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CsvService } from './csv.service.js';
import { DatabasesService } from './databases.service.js';

const SeqResponse = z.object({ seq: z.number().int() });

/** M4 데이터베이스 (04 §8.7, §9.2) — 읽기 page.read, 쓰기 db.edit (DB 페이지 기준) */
@Controller('databases')
export class DatabasesController {
  constructor(
    @Inject(DatabasesService) private readonly dbs: DatabasesService,
    @Inject(CsvService) private readonly csv: CsvService,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  /** DB-01 위치 권한은 서비스 (parentId create_child / 팀스페이스 / 개인, 인라인은 그 페이지 page.edit) */
  @Perm('member')
  @Post()
  async create(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateDatabaseBody)) body: z.output<typeof CreateDatabaseBody>,
  ): Promise<CreateDatabaseResponse> {
    return respond(CreateDatabaseResponse, await this.dbs.create(a, body));
  }

  // ── DB-08 CSV ──
  @Perm('member')
  @Post('csv-uploads')
  async upload(@CurrentActor() a: Actor, @Body() body: unknown): Promise<CsvPreviewResponse> {
    await limitWrite(this.conn.redis, 'csv', a.userId);
    return respond(CsvPreviewResponse, await this.csv.upload(a, body));
  }

  @Perm('member')
  @Post('import')
  async importNew(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CsvImportBody)) body: CsvImportBody,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<CsvImportResponse> {
    await limitWrite(this.conn.redis, 'csv-import', a.userId);
    return csvStatus(reply, respond(CsvImportResponse, await this.csv.importNew(a, body)));
  }

  @Perm('db.edit', { page: 'params.id' })
  @Post(':id/import')
  async append(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CsvAppendBody)) body: CsvAppendBody,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<CsvImportResponse> {
    await limitWrite(this.conn.redis, 'csv-import', a.userId);
    return csvStatus(reply, respond(CsvImportResponse, await this.csv.append(a, id, body)));
  }

  @Perm('page.export', { page: 'params.id' })
  @Get(':id/export.csv')
  async exportCsv(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(CsvExportQuery)) q: z.output<typeof CsvExportQuery>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    await limitWrite(this.conn.redis, 'csv-export', a.userId);
    const r = await this.csv.exportCsv(a, id, q.viewId);
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header(
      'content-disposition',
      `attachment; filename="export.csv"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
    );
    return r.body;
  }

  // ── DB 읽기 ──
  @Perm('page.read', { page: 'params.id' })
  @Get(':id')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DatabaseDto> {
    return respond(DatabaseDto, await this.dbs.dto(a, await this.dbs.page(a, id)));
  }

  @Perm('page.read', { page: 'params.id' })
  @Get(':id/rows/:rowId')
  async getRow(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rowId', ParseUUIDPipe) rowId: string,
  ): Promise<RowDetailResponse> {
    return respond(RowDetailResponse, await this.dbs.getRow(a, id, rowId));
  }

  @Perm('page.read', { page: 'params.id' })
  @WriteLimit('db-query')
  @Post(':id/query')
  @HttpCode(200)
  async query(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(QueryDatabaseBody)) body: z.output<typeof QueryDatabaseBody>,
  ): Promise<QueryDatabaseResponse> {
    return respond(QueryDatabaseResponse, await this.dbs.query(a, id, body));
  }

  // ── DB-02 속성 ──
  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Post(':id/properties')
  async addProperty(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreatePropertyBody)) body: CreatePropertyBody,
  ): Promise<PropertyMutationResponse> {
    return respond(PropertyMutationResponse, await this.dbs.addProperty(a, id, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @Get(':id/properties/deleted')
  async deleted(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return respond(DeletedPropertiesResponse, { items: await this.dbs.deletedProperties(a, id) });
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Patch(':id/properties/:pid')
  async updateProperty(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body(new ZodPipe(UpdatePropertyBody)) body: UpdatePropertyBody,
  ): Promise<PropertyMutationResponse> {
    return respond(PropertyMutationResponse, await this.dbs.updateProperty(a, id, pid, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Delete(':id/properties/:pid')
  async deleteProperty(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
  ) {
    return respond(SeqResponse, await this.dbs.deleteProperty(a, id, pid));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Post(':id/properties/:pid/restore')
  @HttpCode(200)
  async restoreProperty(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
  ): Promise<PropertyMutationResponse> {
    return respond(PropertyMutationResponse, await this.dbs.restoreProperty(a, id, pid));
  }

  @Perm('db.edit', { page: 'params.id' })
  @Get(':id/properties/:pid/convert-preview')
  async convertPreview(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Query(new ZodPipe(ConvertPreviewQuery)) q: z.output<typeof ConvertPreviewQuery>,
  ): Promise<ConvertPreviewResponse> {
    return respond(ConvertPreviewResponse, await this.dbs.convertPreview(a, id, pid, q.type));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Post(':id/properties/:pid/convert')
  @HttpCode(202)
  async convert(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body(new ZodPipe(ConvertPropertyBody)) body: ConvertPropertyBody,
  ): Promise<JobAccepted> {
    return respond(JobAccepted, await this.dbs.startConvert(a, id, pid, body.type, body.config));
  }

  // ── DB-05 보기 ──
  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Post(':id/views')
  async createView(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateViewBody)) body: CreateViewBody,
  ): Promise<ViewMutationResponse> {
    return respond(ViewMutationResponse, await this.dbs.createView(a, id, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Put(':id/views/order')
  async orderViews(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ViewOrderBody)) body: z.output<typeof ViewOrderBody>,
  ) {
    return respond(SeqResponse, await this.dbs.orderViews(a, id, body.viewIds));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Patch(':id/views/:vid')
  async updateView(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
    @Body(new ZodPipe(UpdateViewBody)) body: UpdateViewBody,
  ): Promise<ViewMutationResponse> {
    return respond(ViewMutationResponse, await this.dbs.updateView(a, id, vid, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Delete(':id/views/:vid')
  async deleteView(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
  ) {
    return respond(SeqResponse, await this.dbs.deleteView(a, id, vid));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-cell')
  @Post(':id/views/:vid/move-row')
  @HttpCode(200)
  async moveRow(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
    @Body(new ZodPipe(MoveRowBody)) body: MoveRowBody,
  ): Promise<RowMutationResponse> {
    return respond(RowMutationResponse, await this.dbs.moveRow(a, id, vid, body));
  }

  // ── DB-03·06·07 행 ──
  @Perm('db.edit', { page: 'params.id' })
  @Post(':id/rows')
  async createRow(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateRowBody)) body: CreateRowBody,
  ): Promise<RowMutationResponse> {
    await limitWrite(this.conn.redis, 'db-row', a.userId);
    return respond(RowMutationResponse, await this.dbs.createRow(a, id, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-cell')
  @Patch(':id/rows/:rowId/values')
  async updateValues(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rowId', ParseUUIDPipe) rowId: string,
    @Body(new ZodPipe(UpdateRowValuesBody)) body: UpdateRowValuesBody,
  ): Promise<RowMutationResponse> {
    return respond(
      RowMutationResponse,
      await this.dbs.updateValues(a, id, rowId.toLowerCase(), body.values),
    );
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-cell')
  @Post(':id/rows/bulk')
  @HttpCode(200)
  async bulk(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(BulkRowsBody)) body: BulkRowsBody,
  ): Promise<BulkRowsResponse> {
    return respond(
      BulkRowsResponse,
      await this.dbs.bulk(
        a,
        id,
        body.rowIds,
        body.action,
        body.action === 'update' ? body.values : undefined,
      ),
    );
  }

  // ── TPL-03 행 템플릿 ──
  @Perm('page.read', { page: 'params.id' })
  @Get(':id/row-templates')
  async templates(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return respond(RowTemplateListResponse, { items: await this.dbs.templates(a, id) });
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Post(':id/row-templates')
  async createTemplate(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CreateRowTemplateBody)) body: CreateRowTemplateBody,
  ) {
    return respond(RowTemplateDto, await this.dbs.createTemplate(a, id, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Patch(':id/row-templates/:tid')
  async updateTemplate(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tid', ParseUUIDPipe) tid: string,
    @Body(new ZodPipe(UpdateRowTemplateBody)) body: UpdateRowTemplateBody,
  ) {
    return respond(RowTemplateDto, await this.dbs.updateTemplate(a, id, tid, body));
  }

  @Perm('db.edit', { page: 'params.id' })
  @WriteLimit('db-schema')
  @Delete(':id/row-templates/:tid')
  @HttpCode(204)
  async deleteTemplate(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tid', ParseUUIDPipe) tid: string,
  ): Promise<void> {
    await this.dbs.deleteTemplate(a, id, tid);
  }
}

/** QA3 DB-08: 바로 끝나면 201 {mode:'done'}, worker 작업으로 넘기면 202 {mode:'job'} (04 §9.2, IO 가져오기와 같다) */
function csvStatus(reply: FastifyReply, r: CsvImportResponse): CsvImportResponse {
  reply.status(r.mode === 'job' ? 202 : 201);
  return r;
}
