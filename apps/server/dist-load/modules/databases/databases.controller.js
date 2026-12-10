var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, } from '@nestjs/common';
import { BulkRowsBody, BulkRowsResponse, ConvertPreviewQuery, ConvertPreviewResponse, ConvertPropertyBody, CreateDatabaseBody, CreateDatabaseResponse, CreatePropertyBody, CreateRowBody, CreateRowTemplateBody, CreateViewBody, CsvAppendBody, CsvExportQuery, CsvImportBody, CsvImportResponse, CsvPreviewResponse, DatabaseDto, DeletedPropertiesResponse, JobAccepted, MoveRowBody, PropertyMutationResponse, QueryDatabaseBody, QueryDatabaseResponse, RowMutationResponse, RowTemplateDto, RowTemplateListResponse, UpdatePropertyBody, UpdateRowTemplateBody, UpdateRowValuesBody, UpdateViewBody, ViewMutationResponse, ViewOrderBody, } from '@libro/shared';
import { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit, WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CsvService } from './csv.service.js';
import { DatabasesService } from './databases.service.js';
const SeqResponse = z.object({ seq: z.number().int() });
/** M4 데이터베이스 (04 §8.7, §9.2) — 읽기 page.read, 쓰기 db.edit (DB 페이지 기준) */
let DatabasesController = class DatabasesController {
    dbs;
    csv;
    conn;
    constructor(dbs, csv, conn) {
        this.dbs = dbs;
        this.csv = csv;
        this.conn = conn;
    }
    /** DB-01 위치 권한은 서비스 (parentId create_child / 팀스페이스 / 개인, 인라인은 그 페이지 page.edit) */
    async create(a, body) {
        return respond(CreateDatabaseResponse, await this.dbs.create(a, body));
    }
    // ── DB-08 CSV ──
    async upload(a, body) {
        await rateLimit(this.conn.redis, 'csv', a.userId, 20, 3600);
        return respond(CsvPreviewResponse, await this.csv.upload(a, body));
    }
    async importNew(a, body) {
        await rateLimit(this.conn.redis, 'csv-import', a.userId, 20, 3600);
        return respond(CsvImportResponse, await this.csv.importNew(a, body));
    }
    async append(a, id, body) {
        await rateLimit(this.conn.redis, 'csv-import', a.userId, 20, 3600);
        return respond(CsvImportResponse, await this.csv.append(a, id, body));
    }
    async exportCsv(a, id, q, reply) {
        await rateLimit(this.conn.redis, 'csv-export', a.userId, 60, 3600);
        const r = await this.csv.exportCsv(a, id, q.viewId);
        reply.header('content-type', 'text/csv; charset=utf-8');
        reply.header('content-disposition', `attachment; filename="export.csv"; filename*=UTF-8''${encodeURIComponent(r.filename)}`);
        return r.body;
    }
    // ── DB 읽기 ──
    async get(a, id) {
        return respond(DatabaseDto, await this.dbs.dto(a, await this.dbs.page(a, id)));
    }
    async query(a, id, body) {
        return respond(QueryDatabaseResponse, await this.dbs.query(a, id, body));
    }
    // ── DB-02 속성 ──
    async addProperty(a, id, body) {
        return respond(PropertyMutationResponse, await this.dbs.addProperty(a, id, body));
    }
    async deleted(a, id) {
        return respond(DeletedPropertiesResponse, { items: await this.dbs.deletedProperties(a, id) });
    }
    async updateProperty(a, id, pid, body) {
        return respond(PropertyMutationResponse, await this.dbs.updateProperty(a, id, pid, body));
    }
    async deleteProperty(a, id, pid) {
        return respond(SeqResponse, await this.dbs.deleteProperty(a, id, pid));
    }
    async restoreProperty(a, id, pid) {
        return respond(PropertyMutationResponse, await this.dbs.restoreProperty(a, id, pid));
    }
    async convertPreview(a, id, pid, q) {
        return respond(ConvertPreviewResponse, await this.dbs.convertPreview(a, id, pid, q.type));
    }
    async convert(a, id, pid, body) {
        return respond(JobAccepted, await this.dbs.startConvert(a, id, pid, body.type, body.config));
    }
    // ── DB-05 보기 ──
    async createView(a, id, body) {
        return respond(ViewMutationResponse, await this.dbs.createView(a, id, body));
    }
    async orderViews(a, id, body) {
        return respond(SeqResponse, await this.dbs.orderViews(a, id, body.viewIds));
    }
    async updateView(a, id, vid, body) {
        return respond(ViewMutationResponse, await this.dbs.updateView(a, id, vid, body));
    }
    async deleteView(a, id, vid) {
        return respond(SeqResponse, await this.dbs.deleteView(a, id, vid));
    }
    async moveRow(a, id, vid, body) {
        return respond(RowMutationResponse, await this.dbs.moveRow(a, id, vid, body));
    }
    // ── DB-03·06·07 행 ──
    async createRow(a, id, body) {
        await rateLimit(this.conn.redis, 'db-row', a.userId, 300, 60);
        return respond(RowMutationResponse, await this.dbs.createRow(a, id, body));
    }
    async updateValues(a, id, rowId, body) {
        return respond(RowMutationResponse, await this.dbs.updateValues(a, id, rowId.toLowerCase(), body.values));
    }
    async bulk(a, id, body) {
        return respond(BulkRowsResponse, await this.dbs.bulk(a, id, body.rowIds, body.action, body.action === 'update' ? body.values : undefined));
    }
    // ── TPL-03 행 템플릿 ──
    async templates(a, id) {
        return respond(RowTemplateListResponse, { items: await this.dbs.templates(a, id) });
    }
    async createTemplate(a, id, body) {
        return respond(RowTemplateDto, await this.dbs.createTemplate(a, id, body));
    }
    async updateTemplate(a, id, tid, body) {
        return respond(RowTemplateDto, await this.dbs.updateTemplate(a, id, tid, body));
    }
    async deleteTemplate(a, id, tid) {
        await this.dbs.deleteTemplate(a, id, tid);
    }
};
__decorate([
    Perm('member'),
    Post(),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateDatabaseBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "create", null);
__decorate([
    Perm('member'),
    Post('csv-uploads'),
    __param(0, CurrentActor()),
    __param(1, Body()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "upload", null);
__decorate([
    Perm('member'),
    Post('import'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CsvImportBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "importNew", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    Post(':id/import'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CsvAppendBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "append", null);
__decorate([
    Perm('page.export', { page: 'params.id' }),
    Get(':id/export.csv'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(CsvExportQuery))),
    __param(3, Res({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "exportCsv", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "get", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    WriteLimit('db-query'),
    Post(':id/query'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(QueryDatabaseBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "query", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Post(':id/properties'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreatePropertyBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "addProperty", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    Get(':id/properties/deleted'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "deleted", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Patch(':id/properties/:pid'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('pid', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdatePropertyBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "updateProperty", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Delete(':id/properties/:pid'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('pid', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "deleteProperty", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Post(':id/properties/:pid/restore'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('pid', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "restoreProperty", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    Get(':id/properties/:pid/convert-preview'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('pid', ParseUUIDPipe)),
    __param(3, Query(new ZodPipe(ConvertPreviewQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "convertPreview", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Post(':id/properties/:pid/convert'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('pid', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(ConvertPropertyBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "convert", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Post(':id/views'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreateViewBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "createView", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Put(':id/views/order'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(ViewOrderBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "orderViews", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Patch(':id/views/:vid'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('vid', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdateViewBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "updateView", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Delete(':id/views/:vid'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('vid', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "deleteView", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-cell'),
    Post(':id/views/:vid/move-row'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('vid', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(MoveRowBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "moveRow", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    Post(':id/rows'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreateRowBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "createRow", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-cell'),
    Patch(':id/rows/:rowId/values'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('rowId', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdateRowValuesBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "updateValues", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-cell'),
    Post(':id/rows/bulk'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(BulkRowsBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "bulk", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get(':id/row-templates'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "templates", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Post(':id/row-templates'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreateRowTemplateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "createTemplate", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Patch(':id/row-templates/:tid'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('tid', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdateRowTemplateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "updateTemplate", null);
__decorate([
    Perm('db.edit', { page: 'params.id' }),
    WriteLimit('db-schema'),
    Delete(':id/row-templates/:tid'),
    HttpCode(204),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('tid', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], DatabasesController.prototype, "deleteTemplate", null);
DatabasesController = __decorate([
    Controller('databases'),
    __param(0, Inject(DatabasesService)),
    __param(1, Inject(CsvService)),
    __param(2, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [DatabasesService,
        CsvService, Object])
], DatabasesController);
export { DatabasesController };
//# sourceMappingURL=databases.controller.js.map