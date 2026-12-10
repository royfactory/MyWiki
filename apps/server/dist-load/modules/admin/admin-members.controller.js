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
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, } from '@nestjs/common';
import { AdminMemberListQuery, AdminMemberListResponse, AdminMemberResponse, OwnershipTransferBody, OwnershipTransferResponse, TransferPrivateBody, TransferPrivateResponse, UpdateAdminMemberBody, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { AdminMembersService } from './admin-members.service.js';
/** ADM-01 멤버 관리 (관리자·소유자. 관리자 지정·해제·소유권 이전은 소유자만) */
let AdminMembersController = class AdminMembersController {
    members;
    conn;
    constructor(members, conn) {
        this.members = members;
        this.conn = conn;
    }
    limit(a) {
        return rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
    }
    async list(a, q) {
        return respond(AdminMemberListResponse, await this.members.list(a, q));
    }
    async update(a, id, body) {
        await this.limit(a);
        return respond(AdminMemberResponse, { member: await this.members.update(a, id, body) });
    }
    async transferPrivate(a, id, body) {
        await this.limit(a);
        return respond(TransferPrivateResponse, await this.members.transferPrivate(a, id, body.toUserId));
    }
    async transferOwnership(a, body) {
        await this.limit(a);
        return respond(OwnershipTransferResponse, await this.members.transferOwnership(a, body.toUserId));
    }
};
__decorate([
    Perm('workspace.manage'),
    Get('members'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(AdminMemberListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AdminMembersController.prototype, "list", null);
__decorate([
    Perm('workspace.manage'),
    Patch('members/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateAdminMemberBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AdminMembersController.prototype, "update", null);
__decorate([
    Perm('workspace.manage'),
    Post('members/:id/transfer-private'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(TransferPrivateBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], AdminMembersController.prototype, "transferPrivate", null);
__decorate([
    Perm('workspace.manage_admins'),
    Post('ownership-transfer'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(OwnershipTransferBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AdminMembersController.prototype, "transferOwnership", null);
AdminMembersController = __decorate([
    Controller('admin'),
    __param(0, Inject(AdminMembersService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [AdminMembersService, Object])
], AdminMembersController);
export { AdminMembersController };
//# sourceMappingURL=admin-members.controller.js.map