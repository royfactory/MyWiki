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
import { AddTeamspaceMembersBody, CreateTeamspaceBody, SeqResponse, TeamspaceDto, TeamspaceListQuery, TeamspaceListResponse, TeamspaceMemberListResponse, TeamspaceMembersMutationResponse, TeamspaceMutationResponse, UpdateTeamspaceBody, UpdateTeamspaceMemberBody, } from '@libro/shared';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { TeamspacesService } from './teamspaces.service.js';
const TS = { teamspace: 'params.id' };
/** WS-02 · WS-03 (04 §9.2) */
let TeamspacesController = class TeamspacesController {
    ts;
    constructor(ts) {
        this.ts = ts;
    }
    async list(a, q) {
        return respond(TeamspaceListResponse, { items: await this.ts.list(a, q.archived) });
    }
    /** WS-02 설정 "모든 멤버"면 누구나, "관리자만"이면 관리자 (⁴) */
    async create(a, body) {
        return respond(TeamspaceMutationResponse, await this.ts.create(a, body));
    }
    /** 비공개 비멤버는 404 (관리자는 이름·소유자·멤버 수, ⁵) */
    async get(a, id) {
        return respond(TeamspaceDto, await this.ts.dto(a, id));
    }
    async update(a, id, body) {
        return respond(TeamspaceMutationResponse, await this.ts.update(a, id, body));
    }
    async remove(a, id) {
        return respond(SeqResponse, await this.ts.remove(a, id));
    }
    async archive(a, id) {
        return respond(TeamspaceMutationResponse, await this.ts.setArchived(a, id, true));
    }
    async unarchive(a, id) {
        return respond(TeamspaceMutationResponse, await this.ts.setArchived(a, id, false));
    }
    /** WS-03 공개 팀스페이스만 (서비스) */
    async join(a, id) {
        return respond(TeamspaceMutationResponse, await this.ts.join(a, id));
    }
    async leave(a, id) {
        return respond(TeamspaceMutationResponse, await this.ts.leave(a, id));
    }
    async members(a, id) {
        return respond(TeamspaceMemberListResponse, { items: await this.ts.members(a, id) });
    }
    async addMembers(a, id, body) {
        return respond(TeamspaceMembersMutationResponse, await this.ts.addMembers(a, id, body));
    }
    async updateMember(a, id, subjectId, body) {
        return respond(TeamspaceMembersMutationResponse, await this.ts.updateMember(a, id, subjectId, body.role));
    }
    async removeMember(a, id, subjectId) {
        return respond(TeamspaceMembersMutationResponse, await this.ts.removeMember(a, id, subjectId));
    }
};
__decorate([
    Perm('member'),
    Get(),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(TeamspaceListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "list", null);
__decorate([
    Perm('teamspace.create'),
    Post(),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(CreateTeamspaceBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "create", null);
__decorate([
    Perm('member'),
    Get(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "get", null);
__decorate([
    Perm('teamspace.manage', TS),
    Patch(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(UpdateTeamspaceBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "update", null);
__decorate([
    Perm('teamspace.archive', TS),
    Delete(':id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "remove", null);
__decorate([
    Perm('teamspace.archive', TS),
    Post(':id/archive'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "archive", null);
__decorate([
    Perm('teamspace.archive', TS),
    Post(':id/unarchive'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "unarchive", null);
__decorate([
    Perm('teamspace.join_open', TS),
    Post(':id/join'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "join", null);
__decorate([
    Perm('member'),
    Post(':id/leave'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "leave", null);
__decorate([
    Perm('member'),
    Get(':id/members'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "members", null);
__decorate([
    Perm('teamspace.manage', TS),
    Post(':id/members'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(AddTeamspaceMembersBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "addMembers", null);
__decorate([
    Perm('teamspace.manage', TS),
    Patch(':id/members/:subjectId'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('subjectId', ParseUUIDPipe)),
    __param(3, Body(new ZodPipe(UpdateTeamspaceMemberBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "updateMember", null);
__decorate([
    Perm('teamspace.manage', TS),
    Delete(':id/members/:subjectId'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Param('subjectId', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], TeamspacesController.prototype, "removeMember", null);
TeamspacesController = __decorate([
    Controller('teamspaces'),
    __param(0, Inject(TeamspacesService)),
    __metadata("design:paramtypes", [TeamspacesService])
], TeamspacesController);
export { TeamspacesController };
//# sourceMappingURL=teamspaces.controller.js.map