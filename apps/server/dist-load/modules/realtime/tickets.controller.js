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
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { CollabTicketBody, CollabTicketResponse, collabDocumentName, RealtimeTicketResponse, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { issueTicket } from '../../common/auth/tickets.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { limitWrite } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
/** 04 §8.1 · ADR-15 연결 티켓 (60초 1회용) */
let TicketsController = class TicketsController {
    conn;
    perms;
    constructor(conn, perms) {
        this.conn = conn;
        this.perms = perms;
    }
    /** RT-02 이벤트 WS 티켓 → WSS {base}rt?ticket=…&cursor=<seq> */
    async rt(a) {
        await limitWrite(this.conn.redis, 'rt-ticket', a.userId);
        const t = await issueTicket(this.conn.redis, 'rt', {
            userId: a.userId,
            sessionId: a.sessionId,
            workspaceId: a.workspaceId,
        });
        return respond(RealtimeTicketResponse, {
            ticket: t.ticket,
            expiresAt: t.expiresAt.toISOString(),
        });
    }
    /** COL-01 공동 편집 티켓 (볼 수 없는 페이지면 404) → WSS {base}collab, name=documentName, token=ticket */
    async collab(a, body) {
        await limitWrite(this.conn.redis, 'collab-ticket', a.userId);
        const pageId = body.pageId.toLowerCase();
        const edit = await this.perms.can(a, 'page.edit', pageId);
        const t = await issueTicket(this.conn.redis, 'collab', {
            userId: a.userId,
            sessionId: a.sessionId,
            workspaceId: a.workspaceId,
            pageId,
        });
        return respond(CollabTicketResponse, {
            ticket: t.ticket,
            expiresAt: t.expiresAt.toISOString(),
            documentName: collabDocumentName(pageId),
            readOnly: !edit.allowed,
        });
    }
};
__decorate([
    Perm('self'),
    Post('rt/tickets'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], TicketsController.prototype, "rt", null);
__decorate([
    Perm('page.read', { page: 'body.pageId' }),
    Post('collab/tickets'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CollabTicketBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TicketsController.prototype, "collab", null);
TicketsController = __decorate([
    Controller(),
    __param(0, Inject(CONNECTIONS)),
    __param(1, Inject(PermissionService)),
    __metadata("design:paramtypes", [Object, PermissionService])
], TicketsController);
export { TicketsController };
//# sourceMappingURL=tickets.controller.js.map