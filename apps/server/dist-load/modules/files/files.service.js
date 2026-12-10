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
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { FILE_URL_TTL_SEC, isImageMime, WorkspaceSettings, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso } from '../../common/db/time.js';
import { uuidv7 } from 'uuidv7';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, SIGNER, STORAGE } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
/** 업로드 URL 수명 */
const UPLOAD_TTL_SEC = 15 * 60;
/** 이미지 미리보기를 inline으로 보여 줄 형식 (SVG는 attachment만, FILE-01·03) */
const INLINE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
export const toFileDto = (f) => ({
    id: f.id,
    pageId: f.page_id,
    name: f.name,
    mime: f.detected_mime ?? f.mime,
    size: Number(f.size),
    status: f.status,
    width: f.width,
    height: f.height,
    thumbnails: Object.keys(f.thumb_keys ?? {})
        .map(Number)
        .sort((a, b) => a - b),
    createdAt: iso(f.created_at),
});
/** FILE-01~03 (04 §8.8) */
let FilesService = class FilesService {
    db;
    storage;
    perms;
    publisher;
    signer;
    constructor(db, storage, perms, publisher, signer) {
        this.db = db;
        this.storage = storage;
        this.perms = perms;
        this.publisher = publisher;
        this.signer = signer;
    }
    async get(ws, id) {
        const { rows } = await this.db.execute(sql `SELECT * FROM files WHERE workspace_id = ${ws} AND id = ${id}`);
        return rows[0] ?? null;
    }
    /** FILE-01 업로드 준비: page.edit(가드) + 크기 상한 + 형식 */
    async createUpload(a, body) {
        const ws = a.workspaceId;
        const { rows } = await this.db.execute(sql `SELECT settings FROM workspaces WHERE id = ${ws}`);
        const maxBytes = WorkspaceSettings.parse(rows[0]?.settings ?? {}).maxFileMb * 1024 * 1024;
        if (body.size > maxBytes)
            throw new DomainError('FILE_TOO_LARGE', undefined, { maxBytes });
        if (body.mime.startsWith('image/') && !isImageMime(body.mime))
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        const id = uuidv7();
        const key = `ws/${ws}/files/${id}/${createHash('sha256').update(body.name).digest('hex').slice(0, 16)}`;
        await this.db.execute(sql `
      INSERT INTO files (id, workspace_id, page_id, uploader_id, storage_key, name, mime, size, status)
      VALUES (${id}, ${ws}, ${body.pageId}, ${a.userId}, ${key}, ${body.name}, ${body.mime}, ${body.size}, 'pending')`);
        const upload = await this.storage.presignPut(key, body.mime, body.size, UPLOAD_TTL_SEC);
        const file = (await this.get(ws, id));
        return {
            file: toFileDto(file),
            upload: {
                method: 'PUT',
                url: this.signer.storageUrl(upload.url),
                headers: upload.headers,
                expiresAt: iso(upload.expiresAt),
            },
        };
    }
    /** FILE-01 완료: 올린 사람만, 스토리지 크기 확인 → worker가 형식 검사·EXIF 제거·썸네일 */
    async complete(a, id) {
        const f = await this.get(a.workspaceId, id);
        if (!f || f.uploader_id !== a.userId)
            throw new DomainError('NOT_FOUND');
        if (f.status === 'rejected')
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        const head = await this.storage.head(f.storage_key);
        if (!head || head.size !== Number(f.size))
            throw new DomainError('FILE_UPLOAD_INCOMPLETE');
        if (f.status === 'pending')
            await this.publisher.run(async (_tx, ev) => {
                ev.job(a.workspaceId, 'file.process', { fileId: id }, { dedupeKey: `file.process:${id}` });
            });
        return toFileDto((await this.get(a.workspaceId, id)));
    }
    /** FILE-03 파일 권한: 첨부된 페이지(page_attachments) 또는 처음 올린 페이지 중 하나라도 볼 수 있으면 */
    async assertCanView(a, f) {
        const { rows } = await this.db.execute(sql `
      SELECT page_id FROM page_attachments WHERE workspace_id = ${a.workspaceId} AND file_id = ${f.id}`);
        const pages = [...new Set([...(f.page_id ? [f.page_id] : []), ...rows.map((r) => r.page_id)])];
        const memo = new Map();
        for (const p of pages)
            if (await this.perms.pageRole(a, p, memo))
                return;
        throw new DomainError('NOT_FOUND');
    }
    /** FILE-03 서명 raw 경로 (5분). `<img src>`에 바로 쓴다 */
    async url(a, id, variant, disposition) {
        const f = await this.get(a.workspaceId, id);
        if (!f || f.status === 'rejected')
            throw new DomainError('NOT_FOUND');
        await this.assertCanView(a, f);
        // QA 관찰: 처리 전(pending) 파일은 올린 사람의 미리 보기만, 다른 사람은 409
        if (f.status === 'pending' && f.uploader_id !== a.userId)
            throw new DomainError('FILE_UPLOAD_INCOMPLETE');
        if (variant !== 'original' && !f.thumb_keys?.[variant.replace('thumb', '')])
            throw new DomainError('NOT_FOUND');
        const disp = disposition ??
            (variant !== 'original' || INLINE_MIMES.has(f.detected_mime ?? '') ? 'inline' : 'attachment');
        const exp = Math.floor(Date.now() / 1000) + FILE_URL_TTL_SEC;
        const sig = this.signer.sign(['file', f.id, variant, disp], exp);
        return {
            url: `${this.signer.apiBase()}/files/${f.id}/raw?variant=${variant}&disposition=${disp}&exp=${exp}&sig=${sig}`,
            expiresAt: new Date(exp * 1000).toISOString(),
        };
    }
    /** 서명 검증 → S3 서명 URL. 실행 가능한 형식도 내용 그대로, 이미지 외에는 attachment */
    async raw(id, q) {
        if (!/^[0-9a-f-]{36}$/i.test(id) ||
            !this.signer.verify(['file', id, q.variant, q.disposition], q.exp, q.sig))
            throw new DomainError('NOT_FOUND');
        const { rows } = await this.db.execute(sql `SELECT * FROM files WHERE id = ${id} AND status <> 'rejected'`);
        const f = rows[0];
        if (!f)
            throw new DomainError('NOT_FOUND');
        if (q.variant === 'original') {
            const inline = q.disposition === 'inline' && INLINE_MIMES.has(f.detected_mime ?? '');
            return this.signer.storageUrl(await this.storage.presignGet(f.storage_key, {
                ttlSec: FILE_URL_TTL_SEC,
                filename: f.name,
                inline,
                contentType: inline ? f.detected_mime : 'application/octet-stream',
            }));
        }
        const key = f.thumb_keys?.[q.variant.replace('thumb', '')];
        if (!key)
            throw new DomainError('NOT_FOUND');
        return this.signer.storageUrl(await this.storage.presignGet(key, {
            ttlSec: FILE_URL_TTL_SEC,
            inline: true,
            contentType: 'image/webp',
        }));
    }
};
FilesService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(STORAGE)),
    __param(2, Inject(PermissionService)),
    __param(3, Inject(Publisher)),
    __param(4, Inject(SIGNER)),
    __metadata("design:paramtypes", [Object, Object, PermissionService,
        Publisher, Function])
], FilesService);
export { FilesService };
//# sourceMappingURL=files.service.js.map