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
import { Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, } from '@nestjs/common';
import { CursorQuery, RestoreVersionResponse, VersionDetailDto, VersionDiffQuery, VersionDiffResponse, VersionListResponse, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { CollabCommandClient } from '../../collab/command-client.js';
import { versionFileIds } from '../files/file-access.js';
import { UserRefs } from '../users/user-refs.js';
import { diffDocuments } from './diff.js';
import { snapshotPage } from './snapshot.js';
/** VER-01~03 (04 §6.5) */
let VersionsController = class VersionsController {
    db;
    perms;
    users;
    collab;
    constructor(db, perms, users, collab) {
        this.db = db;
        this.perms = perms;
        this.users = users;
        this.collab = collab;
    }
    async dto(ws, rows) {
        const refs = await this.users.load(ws, rows.flatMap((r) => r.editors));
        return rows.map((r) => ({
            id: r.id,
            pageId: r.page_id,
            title: r.title,
            reason: r.reason,
            editors: r.editors.map((e) => refs.get(e)).filter((x) => !!x),
            createdAt: iso(r.created_at),
        }));
    }
    /** 버전 하나 (그 페이지 version.read, 못 보면 404) */
    async version(a, id, action = 'version.read') {
        const { rows } = await this.db.execute(sql `
      SELECT id, page_id, workspace_id, title, reason, editors, content_json, created_at FROM page_versions WHERE workspace_id = ${a.workspaceId} AND id = ${id}`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        await this.perms.assert(a, action, rows[0].page_id);
        return rows[0];
    }
    async list(a, id, q) {
        const before = q.cursor ? Buffer.from(q.cursor, 'base64url').toString('utf8') : null;
        const { rows } = await this.db.execute(sql `
      SELECT id, page_id, workspace_id, title, reason, editors, '{}'::jsonb AS content_json, created_at FROM page_versions
       WHERE workspace_id = ${a.workspaceId} AND page_id = ${id} ${before ? sql `AND id < ${before}::uuid` : sql ``}
       ORDER BY id DESC LIMIT ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return respond(VersionListResponse, {
            items: await this.dto(a.workspaceId, page),
            nextCursor: rows.length > q.limit ? Buffer.from(page.at(-1).id).toString('base64url') : null,
        });
    }
    async get(a, id) {
        const v = await this.version(a, id);
        const [d] = await this.dto(a.workspaceId, [v]);
        return respond(VersionDetailDto, {
            ...d,
            contentJson: v.content_json,
        });
    }
    /** VER-03 against = current(지금 본문) 또는 같은 페이지의 다른 버전 ID */
    async diff(a, id, q) {
        const v = await this.version(a, id);
        let newer;
        if (q.against === 'current') {
            const { rows } = await this.db.execute(sql `SELECT content_json FROM page_documents WHERE page_id = ${v.page_id}`);
            newer = rows[0]?.content_json ?? { type: 'doc', content: [] };
        }
        else {
            if (!/^[0-9a-f-]{36}$/i.test(q.against))
                throw new DomainError('VALIDATION_FAILED', 'against가 올바르지 않습니다');
            const other = await this.version(a, q.against);
            if (other.page_id !== v.page_id)
                throw new DomainError('VALIDATION_FAILED', '같은 페이지의 버전만 비교합니다');
            newer = other.content_json;
        }
        return respond(VersionDiffResponse, {
            from: v.id,
            to: q.against,
            blocks: diffDocuments(v.content_json, newer),
        });
    }
    /** VER-02 현재를 before_restore 스냅샷으로 남기고 본문·제목을 collab 내부 명령으로 바꾼다 (version.restore, 잠금 불가) */
    async restore(a, id) {
        const v = await this.version(a, id, 'version.restore');
        const snapshotId = await snapshotPage(this.db, a.workspaceId, v.page_id, 'before_restore', [
            a.userId,
        ]);
        const r = await this.collab.send(v.page_id, {
            type: 'replace_content',
            // M3·M4 보안 높음 1: 그 버전이 참조하던 첨부(이 페이지의 옛 첨부)만 허용, 그 밖의 fileId는 collab이 지운다
            payload: {
                contentJson: v.content_json,
                title: v.title,
                allowFileIds: await versionFileIds(this.db, v.id),
            },
            actorId: a.userId,
            reason: 'restore',
            versionId: v.id,
        });
        return respond(RestoreVersionResponse, { docVersion: r.docVersion, snapshotId });
    }
};
__decorate([
    Perm('version.read', { page: 'params.id' }),
    Get('pages/:id/versions'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(CursorQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], VersionsController.prototype, "list", null);
__decorate([
    Perm('member'),
    Get('versions/:id'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], VersionsController.prototype, "get", null);
__decorate([
    Perm('member'),
    Get('versions/:id/diff'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(VersionDiffQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], VersionsController.prototype, "diff", null);
__decorate([
    Perm('member'),
    WriteLimit('version-restore'),
    Post('versions/:id/restore'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], VersionsController.prototype, "restore", null);
VersionsController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __param(3, Inject(CollabCommandClient)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs,
        CollabCommandClient])
], VersionsController);
export { VersionsController };
//# sourceMappingURL=versions.controller.js.map