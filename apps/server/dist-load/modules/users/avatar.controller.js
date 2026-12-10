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
import { Body, Controller, Delete, Get, Inject, Param, Put, Query, Res } from '@nestjs/common';
import { AvatarRawQuery, MeDto } from '@libro/shared';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { loadMe } from '../me/me.repo.js';
import { AvatarService } from './avatar.service.js';
import { UserRefs } from './user-refs.js';
/** AUTH-04 아바타 */
let AvatarController = class AvatarController {
    avatars;
    users;
    db;
    conn;
    constructor(avatars, users, db, conn) {
        this.avatars = avatars;
        this.users = users;
        this.db = db;
        this.conn = conn;
    }
    async me(a) {
        return respond(MeDto, (await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u))));
    }
    /** 본문 = 이미지 바이트 (image/jpeg|png|webp, 5MB 이하) */
    async put(a, body) {
        await rateLimit(this.conn.redis, 'avatar', a.userId, 10, 3600);
        if (!Buffer.isBuffer(body) || body.length === 0)
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        await this.avatars.set(a.userId, body);
        return this.me(a);
    }
    async remove(a) {
        await this.avatars.clear(a.userId);
        return this.me(a);
    }
    /** 서명된 아바타 경로 → 302 (쿠키·헤더 없이 <img src>) */
    async raw(id, q, reply) {
        const to = await this.avatars.raw(id, q);
        reply
            .header('cache-control', 'private, max-age=600')
            .header('referrer-policy', 'no-referrer')
            .redirect(to, 302);
    }
};
__decorate([
    Perm('self'),
    Put('me/avatar'),
    __param(0, CurrentActor()),
    __param(1, Body()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AvatarController.prototype, "put", null);
__decorate([
    Perm('self'),
    Delete('me/avatar'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AvatarController.prototype, "remove", null);
__decorate([
    Public(),
    Get('users/:id/avatar'),
    __param(0, Param('id')),
    __param(1, Query(new ZodPipe(AvatarRawQuery))),
    __param(2, Res()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object, Object]),
    __metadata("design:returntype", Promise)
], AvatarController.prototype, "raw", null);
AvatarController = __decorate([
    Controller(),
    __param(0, Inject(AvatarService)),
    __param(1, Inject(UserRefs)),
    __param(2, Inject(DB)),
    __param(3, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [AvatarService,
        UserRefs, Object, Object])
], AvatarController);
export { AvatarController };
//# sourceMappingURL=avatar.controller.js.map