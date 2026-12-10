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
import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Res, HttpCode, } from '@nestjs/common';
import { CompleteUploadResponse, CreateUploadBody, CreateUploadResponse, FileRawQuery, FileUrlQuery, FileUrlResponse, } from '@libro/shared';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { FilesService } from './files.service.js';
/** FILE-01~03 (04 §8.8) */
let FilesController = class FilesController {
    files;
    conn;
    constructor(files, conn) {
        this.files = files;
        this.conn = conn;
    }
    /** FILE-01 업로드는 그 페이지 page.edit */
    async createUpload(a, body) {
        await rateLimit(this.conn.redis, 'file-upload', a.userId, 60, 60);
        return respond(CreateUploadResponse, await this.files.createUpload(a, body));
    }
    /** 올린 사람만 (남의 파일은 404, 서비스) */
    async complete(a, id) {
        return respond(CompleteUploadResponse, await this.files.complete(a, id));
    }
    /** FILE-03 첨부가 속한 페이지 page.read (서비스) → 서명 raw 경로 */
    async url(a, id, q) {
        await rateLimit(this.conn.redis, 'file-url', a.userId, 600, 60);
        return respond(FileUrlResponse, await this.files.url(a, id, q.variant, q.disposition));
    }
    /** 서명(HMAC, 5분)으로만 연다 → 302 S3 서명 URL. 쿠키·헤더 없이 <img src>에 쓴다 */
    async raw(id, q, reply) {
        const to = await this.files.raw(id, q);
        reply
            .header('cache-control', 'private, max-age=60')
            .header('referrer-policy', 'no-referrer')
            .redirect(to, 302);
    }
};
__decorate([
    Perm('page.edit', { page: 'body.pageId' }),
    Post('uploads'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateUploadBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "createUpload", null);
__decorate([
    Perm('member'),
    Post(':id/complete'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "complete", null);
__decorate([
    Perm('member'),
    Get(':id/url'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(FileUrlQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "url", null);
__decorate([
    Public(),
    Get(':id/raw'),
    __param(0, Param('id')),
    __param(1, Query(new ZodPipe(FileRawQuery))),
    __param(2, Res()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object, Object]),
    __metadata("design:returntype", Promise)
], FilesController.prototype, "raw", null);
FilesController = __decorate([
    Controller('files'),
    __param(0, Inject(FilesService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [FilesService, Object])
], FilesController);
export { FilesController };
//# sourceMappingURL=files.controller.js.map