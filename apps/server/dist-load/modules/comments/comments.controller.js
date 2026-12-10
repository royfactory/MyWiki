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
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query, } from '@nestjs/common';
import { CommentMutationResponse, CreateCommentBody, CreateCommentResponse, ThreadListQuery, ThreadListResponse, ThreadMutationResponse, UpdateCommentBody, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CommentsService } from './comments.service.js';
/** CMT-01~03 (04 §9.2) */
let CommentsController = class CommentsController {
    comments;
    conn;
    constructor(comments, conn) {
        this.comments = comments;
        this.conn = conn;
    }
    async list(a, id, q) {
        return respond(ThreadListResponse, { items: await this.comments.list(a, id, q.status) });
    }
    async create(a, id, body) {
        await rateLimit(this.conn.redis, 'comment', a.userId, 30, 60);
        return respond(CreateCommentResponse, await this.comments.create(a, id, body));
    }
    /** 자기 댓글만 (서비스: 페이지 page.read → 404, 남의 댓글 403, comment.edit_own) */
    async update(a, id, body) {
        // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
        await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
        return respond(CommentMutationResponse, await this.comments.update(a, id, body.body));
    }
    /** 자기 댓글(comment.edit_own) 또는 page full(comment.delete_any) — 서비스 */
    async remove(a, id) {
        // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
        await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
        return respond(CommentMutationResponse, await this.comments.remove(a, id));
    }
    /** comment.resolve (서비스: 스레드의 페이지 기준) */
    async resolve(a, id) {
        // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
        await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
        return respond(ThreadMutationResponse, await this.comments.setResolved(a, id, true));
    }
    async reopen(a, id) {
        // M2 보안 L-1: 댓글 쓰기 계열 전체 제한
        await rateLimit(this.conn.redis, 'comment-write', a.userId, 60, 60);
        return respond(ThreadMutationResponse, await this.comments.setResolved(a, id, false));
    }
};
__decorate([
    Perm('page.read', { page: 'params.id' }),
    Get('pages/:id/comments'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(ThreadListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "list", null);
__decorate([
    Perm('comment.create', { page: 'params.id' }),
    Post('pages/:id/comments'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(CreateCommentBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "create", null);
__decorate([
    Perm('member'),
    Patch('comments/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateCommentBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "update", null);
__decorate([
    Perm('member'),
    Delete('comments/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "remove", null);
__decorate([
    Perm('member'),
    Post('comment-threads/:id/resolve'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "resolve", null);
__decorate([
    Perm('member'),
    Post('comment-threads/:id/reopen'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], CommentsController.prototype, "reopen", null);
CommentsController = __decorate([
    Controller(),
    __param(0, Inject(CommentsService)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [CommentsService, Object])
], CommentsController);
export { CommentsController };
//# sourceMappingURL=comments.controller.js.map