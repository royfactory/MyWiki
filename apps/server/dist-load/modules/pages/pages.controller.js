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
import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, } from '@nestjs/common';
import { Breadcrumb, CreatePageBody, CreatePageResponse, DuplicatePageBody, DuplicatePageResponse, MoveBlocksBody, MoveBlocksResponse, MovePageBody, MovePageResponse, MovePreviewQuery, MovePreviewResponse, PageDto, PageInfo, TrashPageResponse, UpdatePageBody, UpdatePageResponse, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { idempotent } from '../../common/idempotency.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { PagesService } from './pages.service.js';
const uuid = new ParseUUIDPipe({ version: undefined });
/** PAGE-01~07 (04 §9.2). 제목·본문은 collab, 나머지 메타는 여기 */
let PagesController = class PagesController {
    pages;
    conn;
    constructor(pages, conn) {
        this.pages = pages;
        this.conn = conn;
    }
    /** PAGE-01 위치별 권한은 서비스가 확인한다 (부모 page.create_child · 팀스페이스 멤버 · 개인 공간) */
    async create(a, body, key) {
        return respond(CreatePageResponse, await idempotent(this.conn.redis, a.userId, 'page.create', key, body, () => this.pages.create(a, body)));
    }
    async get(a, id) {
        return respond(PageDto, await this.pages.get(a, id));
    }
    /** PAGE-02·05 잠금은 page.lock, 나머지는 page.edit — 본문에 따라 달라 서비스가 확인한다 */
    async update(a, id, body) {
        return respond(UpdatePageResponse, await this.pages.update(a, id, body));
    }
    /** VER-04 휴지통으로 (하위 포함) */
    async trash(a, id) {
        return respond(TrashPageResponse, await this.pages.trash(a, id));
    }
    /** PAGE-04 페이지 full + 원래·새 부모 edit (서비스) */
    async move(a, id, body) {
        return respond(MovePageResponse, await this.pages.move(a, id, body));
    }
    async movePreview(a, id, q) {
        return respond(MovePreviewResponse, await this.pages.movePreview(a, id, q));
    }
    /** PAGE-05 원본 page.read + 대상 위치 생성 권한(서비스). 500페이지 초과는 worker */
    async duplicate(a, id, body, key) {
        return respond(DuplicatePageResponse, await idempotent(this.conn.redis, a.userId, `page.duplicate:${id}`, key, body, () => this.pages.duplicate(a, id, body)));
    }
    async breadcrumb(a, id) {
        return respond(Breadcrumb, await this.pages.breadcrumbOf(a, id));
    }
    async info(a, id) {
        return respond(PageInfo, await this.pages.info(a, id));
    }
    /** PAGE-07 최근 방문 기록 */
    async visit(a, id) {
        await this.pages.visit(a, id);
    }
    /** BLK-06 원본 page.edit(가드) + 대상 page.edit(서비스) → collab 내부 명령 */
    async moveBlocks(a, id, body) {
        return respond(MoveBlocksResponse, await this.pages.moveBlocks(a, id, body));
    }
};
__decorate([
    Perm('member'),
    Post(),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreatePageBody))),
    __param(2, Headers('idempotency-key')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "create", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "get", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Patch(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __param(2, Body(new ZodPipe(UpdatePageBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "update", null);
__decorate([
    Perm('page.trash', { page: 'params.id' }),
    Delete(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "trash", null);
__decorate([
    Perm('page.move', { page: 'params.id' }),
    Post(':id/move'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __param(2, Body(new ZodPipe(MovePageBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "move", null);
__decorate([
    Perm('page.move', { page: 'params.id' }),
    Get(':id/move-preview'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __param(2, Query(new ZodPipe(MovePreviewQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "movePreview", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Post(':id/duplicate'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __param(2, Body(new ZodPipe(DuplicatePageBody))),
    __param(3, Headers('idempotency-key')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "duplicate", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get(':id/breadcrumb'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "breadcrumb", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get(':id/info'),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "info", null);
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Post(':id/visit'),
    HttpCode(204),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "visit", null);
__decorate([
    Perm('page.edit', { page: 'params.id' }),
    Post(':id/blocks/move-to'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', uuid)),
    __param(2, Body(new ZodPipe(MoveBlocksBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], PagesController.prototype, "moveBlocks", null);
PagesController = __decorate([
    Controller('pages'),
    __param(0, Inject(PagesService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [PagesService, Object])
], PagesController);
export { PagesController };
//# sourceMappingURL=pages.controller.js.map