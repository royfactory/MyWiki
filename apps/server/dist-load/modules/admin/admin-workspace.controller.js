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
import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, Inject, Param, Patch, Put, Query, Res, } from '@nestjs/common';
import { AdminWorkspaceDto, AVATAR_MIME_TYPES, EditableWorkspaceSettings, UpdateAdminWorkspaceBody, WorkspaceLogoQuery, WorkspaceSettings, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { CurrentActor, Perm, Public } from '../../common/auth/decorators.js';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB, SIGNER, STORAGE } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { LOGO_SIZE, workspaceLogoUrl } from './logo.js';
/** ADM-03 워크스페이스 설정 (이름·로고·팀스페이스 생성 권한·파일 상한·휴지통 기간·검토 주기·이메일 기본값) */
let AdminWorkspaceController = class AdminWorkspaceController {
    db;
    conn;
    storage;
    signer;
    constructor(db, conn, storage, signer) {
        this.db = db;
        this.conn = conn;
        this.storage = storage;
        this.signer = signer;
    }
    async load(ws) {
        const { rows } = await this.db.execute(sql `SELECT id, name, slug, logo_key, settings FROM workspaces WHERE id = ${ws}`);
        if (!rows[0])
            throw new DomainError('NOT_FOUND');
        return rows[0];
    }
    async dto(ws) {
        const w = await this.load(ws);
        return respond(AdminWorkspaceDto, {
            id: w.id,
            name: w.name,
            slug: w.slug,
            logoUrl: workspaceLogoUrl(this.signer, w.id, w.logo_key),
            settings: EditableWorkspaceSettings.parse(WorkspaceSettings.parse(w.settings ?? {})),
        });
    }
    async get(a) {
        return this.dto(a.workspaceId);
    }
    /** 바뀐 값만 저장·감사 로그 (workspace.settings_changed {before, after}) */
    async update(a, body) {
        await rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
        const ws = a.workspaceId;
        await this.db.transaction(async (tx) => {
            const { rows } = await tx.execute(sql `SELECT name, settings FROM workspaces WHERE id = ${ws} FOR UPDATE`);
            const cur = rows[0];
            if (!cur)
                throw new DomainError('NOT_FOUND');
            const raw = { ...(cur.settings ?? {}) };
            const effective = WorkspaceSettings.parse(raw);
            const before = {};
            const after = {};
            for (const [k, v] of Object.entries(body.settings ?? {})) {
                if (v === undefined)
                    continue;
                const prev = effective[k];
                if (prev !== v) {
                    before[k] = prev;
                    after[k] = v;
                }
                raw[k] = v;
            }
            if (body.name !== undefined && body.name !== cur.name) {
                before.name = cur.name;
                after.name = body.name;
            }
            if (!Object.keys(after).length)
                return;
            WorkspaceSettings.parse(raw);
            await tx.execute(sql `
        UPDATE workspaces SET settings = ${JSON.stringify(raw)}::jsonb${body.name !== undefined ? sql `, name = ${body.name}` : sql ``}
         WHERE id = ${ws}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'workspace.settings_changed',
                targetType: 'workspace',
                targetId: ws,
                data: { before, after },
            });
        });
        return this.dto(ws);
    }
    /** 본문 = 이미지 바이트 (image/jpeg|png|webp, 5MB). 256px 정사각 webp로 저장 */
    async putLogo(a, body) {
        await rateLimit(this.conn.redis, 'logo', a.userId, 10, 3600);
        if (!Buffer.isBuffer(body) || body.length === 0)
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        const type = await fileTypeFromBuffer(body);
        if (!type || !AVATAR_MIME_TYPES.includes(type.mime))
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        const ws = a.workspaceId;
        const base = `workspace-logos/${ws}/${randomUUID()}`;
        let out;
        try {
            out = await sharp(body, { failOn: 'error', limitInputPixels: 50_000_000 })
                .rotate()
                .resize(LOGO_SIZE, LOGO_SIZE, { fit: 'cover', position: 'attention' })
                .webp({ quality: 90 })
                .toBuffer();
        }
        catch {
            throw new DomainError('FILE_TYPE_NOT_ALLOWED', '이미지를 읽을 수 없습니다');
        }
        await this.storage.put(`${base}/${LOGO_SIZE}.webp`, out, 'image/webp');
        await this.db.transaction(async (tx) => {
            await tx.execute(sql `UPDATE workspaces SET logo_key = ${base} WHERE id = ${ws}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'workspace.logo_changed',
                targetType: 'workspace',
                targetId: ws,
                data: { removed: false },
            });
        });
        return this.dto(ws);
    }
    async deleteLogo(a) {
        const ws = a.workspaceId;
        await this.db.transaction(async (tx) => {
            await tx.execute(sql `UPDATE workspaces SET logo_key = NULL WHERE id = ${ws}`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'workspace.logo_changed',
                targetType: 'workspace',
                targetId: ws,
                data: { removed: true },
            });
        });
        return this.dto(ws);
    }
    /** 서명된 로고 경로 → 302 (쿠키·헤더 없이 <img src>) */
    async raw(id, q, reply) {
        if (!/^[0-9a-f-]{36}$/i.test(id) || !this.signer.verify(['logo', id, q.v], q.exp, q.sig))
            throw new DomainError('NOT_FOUND');
        const { rows } = await this.db.execute(sql `SELECT logo_key FROM workspaces WHERE id = ${id}`);
        const key = rows[0]?.logo_key;
        if (!key || key.split('/').at(-1) !== q.v)
            throw new DomainError('NOT_FOUND');
        const to = this.signer.storageUrl(await this.storage.presignGet(`${key}/${LOGO_SIZE}.webp`, {
            ttlSec: 3600,
            inline: true,
            contentType: 'image/webp',
        }));
        reply
            .header('cache-control', 'private, max-age=600')
            .header('referrer-policy', 'no-referrer')
            .redirect(to, 302);
    }
};
__decorate([
    Perm('workspace.manage'),
    Get('admin/workspace'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AdminWorkspaceController.prototype, "get", null);
__decorate([
    Perm('workspace.manage'),
    Patch('admin/workspace'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(UpdateAdminWorkspaceBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AdminWorkspaceController.prototype, "update", null);
__decorate([
    Perm('workspace.manage'),
    Put('admin/workspace/logo'),
    __param(0, CurrentActor()),
    __param(1, Body()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], AdminWorkspaceController.prototype, "putLogo", null);
__decorate([
    Perm('workspace.manage'),
    Delete('admin/workspace/logo'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], AdminWorkspaceController.prototype, "deleteLogo", null);
__decorate([
    Public(),
    Get('workspaces/:id/logo'),
    __param(0, Param('id')),
    __param(1, Query(new ZodPipe(WorkspaceLogoQuery))),
    __param(2, Res()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object, Object]),
    __metadata("design:returntype", Promise)
], AdminWorkspaceController.prototype, "raw", null);
AdminWorkspaceController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(CONNECTIONS)),
    __param(2, Inject(STORAGE)),
    __param(3, Inject(SIGNER)),
    __metadata("design:paramtypes", [Object, Object, Object, Function])
], AdminWorkspaceController);
export { AdminWorkspaceController };
//# sourceMappingURL=admin-workspace.controller.js.map