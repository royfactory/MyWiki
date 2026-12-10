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
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, } from '@nestjs/common';
import { CreateExportBody, CreateImportBody, CreateImportUploadBody, CreateImportUploadResponse, ExportDownloadResponse, ExportJobDto, ExportJobListResponse, ImportJobDto, ImportJobListResponse, IO_LIMITS, IoJobListQuery, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { IoService } from './io.service.js';
/** IO-01~06 가져오기·내보내기 (04 §8.9, §9.2) */
let IoController = class IoController {
    io;
    conn;
    constructor(io, conn) {
        this.io = io;
        this.conn = conn;
    }
    limit(a) {
        return rateLimit(this.conn.redis, 'io', a.userId, IO_LIMITS.requestsPerHour, 3600);
    }
    /** 올린 사람만 쓰는 uploadId (위치 권한은 POST /imports에서) */
    async upload(a, body) {
        await this.limit(a);
        return respond(CreateImportUploadResponse, await this.io.createUpload(a, body));
    }
    /** 서비스: 대상 위치 page.edit/page.import·팀스페이스 루트 생성 권한 (없으면 404/403) */
    async createImport(a, body) {
        await this.limit(a);
        return respond(ImportJobDto, await this.io.createImport(a, body));
    }
    async listImports(a, q) {
        return respond(ImportJobListResponse, { items: await this.io.listImports(a, q.limit) });
    }
    /** 만든 사람만 (남의 작업은 404) */
    async getImport(a, id) {
        return respond(ImportJobDto, await this.io.getImport(a, id));
    }
    async retryImport(a, id) {
        await this.limit(a);
        return respond(ImportJobDto, await this.io.retryImport(a, id));
    }
    /** IO-04·05 보기 이상 (page.export). 하위는 worker가 권한으로 거른다 */
    async createExport(a, body) {
        await this.limit(a);
        return respond(ExportJobDto, await this.io.createExport(a, body));
    }
    async listExports(a, q) {
        return respond(ExportJobListResponse, { items: await this.io.listExports(a, q.limit) });
    }
    async getExport(a, id) {
        return respond(ExportJobDto, await this.io.getExport(a, id));
    }
    async retryExport(a, id) {
        await this.limit(a);
        return respond(ExportJobDto, await this.io.retryExport(a, id));
    }
    /** 만든 사람만, 결과 만료(24시간) 전까지 */
    async download(a, id) {
        return respond(ExportDownloadResponse, await this.io.download(a, id));
    }
};
__decorate([
    Perm('member'),
    Post('imports/uploads'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateImportUploadBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "upload", null);
__decorate([
    Perm('member'),
    Post('imports'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateImportBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "createImport", null);
__decorate([
    Perm('member'),
    Get('imports'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(IoJobListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "listImports", null);
__decorate([
    Perm('member'),
    Get('imports/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "getImport", null);
__decorate([
    Perm('member'),
    Post('imports/:id/retry'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "retryImport", null);
__decorate([
    Perm('page.export', { page: 'body.pageId' }),
    Post('exports'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateExportBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "createExport", null);
__decorate([
    Perm('member'),
    Get('exports'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(IoJobListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "listExports", null);
__decorate([
    Perm('member'),
    Get('exports/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "getExport", null);
__decorate([
    Perm('member'),
    Post('exports/:id/retry'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "retryExport", null);
__decorate([
    Perm('member'),
    Get('exports/:id/download'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], IoController.prototype, "download", null);
IoController = __decorate([
    Controller(),
    __param(0, Inject(IoService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [IoService, Object])
], IoController);
export { IoController };
//# sourceMappingURL=io.controller.js.map