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
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, } from '@nestjs/common';
import { AccessMutationResponse, AccessRequestDto, ApproveAccessRequestBody, CreateAccessRequestBody, CreateGrantBody, InheritPreviewQuery, InheritPreviewResponse, PageAccessResponse, SetInheritBody, UpdateGrantBody, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit, WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { AccessService } from './access.service.js';
/** PERM-02~05 (04 §9.2) */
let AccessController = class AccessController {
    access;
    conn;
    constructor(access, conn) {
        this.access = access;
        this.conn = conn;
    }
    async get(a, id) {
        return respond(PageAccessResponse, await this.access.access(a, id));
    }
    async add(a, id, body) {
        return respond(AccessMutationResponse, await this.access.addGrant(a, id, body));
    }
    async update(a, id, grantId, body) {
        return respond(AccessMutationResponse, await this.access.updateGrant(a, id, grantId, body.role));
    }
    async remove(a, id, grantId) {
        return respond(AccessMutationResponse, await this.access.removeGrant(a, id, grantId));
    }
    async inherit(a, id, body) {
        return respond(AccessMutationResponse, await this.access.setInherit(a, id, body.inherit));
    }
    async inheritPreview(a, id, q) {
        return respond(InheritPreviewResponse, await this.access.inheritPreview(a, id, q.inherit));
    }
    /** PERM-05 존재 여부를 드러내지 않는 같은 응답 (202) */
    async request(a, body) {
        await rateLimit(this.conn.redis, 'access-request', a.userId, 30, 3600);
        await this.access.requestAccess(a, body.pageId.toLowerCase(), body.reason);
        return { accepted: true };
    }
    /** 그 페이지 page.share (서비스, 볼 수 없으면 404) */
    async approve(a, id, body) {
        return respond(AccessRequestDto, await this.access.decide(a, id, body.role));
    }
    async deny(a, id) {
        return respond(AccessRequestDto, await this.access.decide(a, id, null));
    }
};
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get('pages/:id/access'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "get", null);
__decorate([
    Perm('page.share', { page: 'params.id' }),
    WriteLimit('share'),
    Post('pages/:id/grants'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreateGrantBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "add", null);
__decorate([
    Perm('page.share', { page: 'params.id' }),
    WriteLimit('share'),
    Patch('pages/:id/grants/:grantId'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('grantId', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdateGrantBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "update", null);
__decorate([
    Perm('page.share', { page: 'params.id' }),
    WriteLimit('share'),
    Delete('pages/:id/grants/:grantId'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('grantId', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "remove", null);
__decorate([
    Perm('page.inherit', { page: 'params.id' }),
    WriteLimit('share'),
    Put('pages/:id/inherit'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(SetInheritBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "inherit", null);
__decorate([
    Perm('page.inherit', { page: 'params.id' }),
    Get('pages/:id/inherit-preview'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(InheritPreviewQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "inheritPreview", null);
__decorate([
    Perm('member'),
    Post('access-requests'),
    HttpCode(202),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateAccessRequestBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "request", null);
__decorate([
    Perm('member'),
    WriteLimit('share'),
    Post('access-requests/:id/approve'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(ApproveAccessRequestBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "approve", null);
__decorate([
    Perm('member'),
    WriteLimit('share'),
    Post('access-requests/:id/deny'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], AccessController.prototype, "deny", null);
AccessController = __decorate([
    Controller(),
    __param(0, Inject(AccessService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [AccessService, Object])
], AccessController);
export { AccessController };
//# sourceMappingURL=access.controller.js.map