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
import { Inject, Injectable } from '@nestjs/common';
import { IO_LIMITS, importMaxBytes, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { audit } from '../../common/audit.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB, SIGNER, STORAGE } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { FilesService } from '../files/files.service.js';
import { PagesService } from '../pages/pages.service.js';
import { activeJobCount, getExportJob, getImportJob, importSourceAvailable, lockUserJobs, toExportDto, toImportDto, } from './io.repo.js';
// IO-01~06 API 쪽: 업로드 준비, 작업 만들기(위치 권한·동시 3개), 조회(만든 사람만), 다시 시도, 다운로드 서명 URL.
// 실제 변환은 worker (jobs/io.ts)
const uploadKey = (id) => `io:upload:${id}`;
/** 아직 작업에 쓰이지 않은 업로드 원본 (점수 = 만료 시각 ms) → cron이 지운다 */
export const IO_UPLOADS_ZSET = 'io:uploads';
const TTL_SEC = IO_LIMITS.resultTtlHours * 3600;
const EXTENSIONS = {
    markdown: ['.md', '.markdown', '.zip'],
    docx: ['.docx'],
    confluence: ['.zip'],
};
const mimeOf = (name) => name.toLowerCase().endsWith('.zip')
    ? 'application/zip'
    : name.toLowerCase().endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'text/markdown';
let IoService = class IoService {
    db;
    storage;
    perms;
    publisher;
    pages;
    files;
    conn;
    signer;
    constructor(db, storage, perms, publisher, pages, files, conn, signer) {
        this.db = db;
        this.storage = storage;
        this.perms = perms;
        this.publisher = publisher;
        this.pages = pages;
        this.files = files;
        this.conn = conn;
        this.signer = signer;
    }
    /** IO-01~03 원본 업로드 준비: 형식·크기 확인 → 서명 PUT URL (원본은 24시간 보관) */
    async createUpload(a, body) {
        const lower = body.name.toLowerCase();
        if (!EXTENSIONS[body.kind].some((e) => lower.endsWith(e)))
            throw new DomainError('FILE_TYPE_NOT_ALLOWED');
        const maxBytes = importMaxBytes(body.kind);
        if (body.size > maxBytes)
            throw new DomainError('FILE_TOO_LARGE', undefined, { maxBytes });
        const id = uuidv7();
        const key = `imports/${a.workspaceId}/${id}/source`;
        const up = await this.storage.presignPut(key, mimeOf(body.name), body.size, IO_LIMITS.uploadTtlSec);
        const rec = {
            userId: a.userId,
            workspaceId: a.workspaceId,
            key,
            name: body.name,
            size: body.size,
            kind: body.kind,
        };
        await this.conn.redis
            .multi()
            .set(uploadKey(id), JSON.stringify(rec), 'EX', TTL_SEC)
            .zadd(IO_UPLOADS_ZSET, Date.now() + TTL_SEC * 1000, key)
            .exec();
        return {
            uploadId: id,
            upload: {
                method: 'PUT',
                url: this.signer.storageUrl(up.url),
                headers: up.headers,
                expiresAt: iso(up.expiresAt),
            },
        };
    }
    /** 대상 위치 `편집` 이상 (IO-01). 볼 수 없으면 404, 볼 수 있지만 역할 부족이면 403 */
    async assertTarget(db, a, t) {
        if (t.pageId) {
            await this.perms.assert(a, 'page.edit', t.pageId);
            return;
        }
        if (t.parentId)
            await this.perms.assert(a, 'page.import', t.parentId);
        await this.pages.resolveTarget(db, a, {
            parentId: t.parentId,
            teamspaceId: t.teamspaceId,
            private: t.private,
        });
    }
    async enforceLimit(tx, a) {
        await lockUserJobs(tx, a.workspaceId, a.userId);
        if ((await activeJobCount(tx, a.workspaceId, a.userId)) >= IO_LIMITS.concurrentJobsPerUser)
            throw new DomainError('JOB_LIMIT', undefined, { max: IO_LIMITS.concurrentJobsPerUser });
    }
    async createImport(a, body) {
        const ws = a.workspaceId;
        await this.assertTarget(this.db, a, body.target);
        let source;
        if (body.uploadId) {
            const raw = await this.conn.redis.get(uploadKey(body.uploadId));
            const u = raw ? JSON.parse(raw) : null;
            if (!u || u.userId !== a.userId || u.workspaceId !== ws)
                throw new DomainError('NOT_FOUND');
            if (u.kind !== body.kind)
                throw new DomainError('VALIDATION_FAILED', '올린 형식과 다릅니다');
            const head = await this.storage.head(u.key);
            if (!head || head.size !== u.size)
                throw new DomainError('FILE_UPLOAD_INCOMPLETE');
            source = { key: u.key, fileId: null, name: u.name, size: u.size };
        }
        else {
            const f = await this.files.get(ws, body.fileId);
            if (!f || f.status === 'rejected')
                throw new DomainError('NOT_FOUND');
            await this.files.assertCanView(a, f);
            if (f.status !== 'ready')
                throw new DomainError('FILE_UPLOAD_INCOMPLETE');
            const maxBytes = importMaxBytes(body.kind);
            if (Number(f.size) > maxBytes)
                throw new DomainError('FILE_TOO_LARGE', undefined, { maxBytes });
            source = { key: null, fileId: f.id, name: f.name, size: Number(f.size) };
        }
        const id = uuidv7();
        await this.publisher.run(async (tx, ev) => {
            await this.enforceLimit(tx, a);
            await tx.execute(sql `
        INSERT INTO import_jobs (id, workspace_id, user_id, kind, file_id, target, source_key, source_name, source_size, source_expires_at)
        VALUES (${id}, ${ws}, ${a.userId}, ${body.kind}, ${source.fileId}, ${JSON.stringify(body.target)}::jsonb,
                ${source.key}, ${source.name}, ${source.size},
                ${source.key ? sql `now() + make_interval(secs => ${TTL_SEC})` : sql `NULL`})`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'page.imported',
                targetType: 'page',
                ...(body.target.pageId || body.target.parentId
                    ? { targetId: (body.target.pageId ?? body.target.parentId) }
                    : {}),
                data: { jobId: id, kind: body.kind, target: body.target, sourceName: source.name },
            });
            ev.job(ws, 'io.import', { importJobId: id });
        });
        if (body.uploadId)
            await this.conn.redis
                .multi()
                .del(uploadKey(body.uploadId))
                .zrem(IO_UPLOADS_ZSET, source.key)
                .exec();
        return toImportDto((await getImportJob(this.db, ws, id)));
    }
    async ownImport(a, id) {
        const r = await getImportJob(this.db, a.workspaceId, id);
        if (!r || r.user_id !== a.userId)
            throw new DomainError('NOT_FOUND');
        return r;
    }
    async ownExport(a, id) {
        const r = await getExportJob(this.db, a.workspaceId, id);
        if (!r || r.user_id !== a.userId)
            throw new DomainError('NOT_FOUND');
        return r;
    }
    async getImport(a, id) {
        return toImportDto(await this.ownImport(a, id));
    }
    async getExport(a, id) {
        return toExportDto(await this.ownExport(a, id));
    }
    async listImports(a, limit) {
        const { rows } = await this.db.execute(sql `
      SELECT * FROM import_jobs WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId}
       ORDER BY created_at DESC, id DESC LIMIT ${limit}`);
        return rows.map(toImportDto);
    }
    async listExports(a, limit) {
        const { rows } = await this.db.execute(sql `
      SELECT * FROM export_jobs WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId}
       ORDER BY created_at DESC, id DESC LIMIT ${limit}`);
        return rows.map(toExportDto);
    }
    /** IO-06 실패한 가져오기 다시 시도 (원본이 남아 있을 때, 위치 권한 다시 확인) */
    async retryImport(a, id) {
        const r = await this.ownImport(a, id);
        if (r.status !== 'failed' || !importSourceAvailable(r))
            throw new DomainError('JOB_NOT_RETRYABLE');
        await this.assertTarget(this.db, a, r.target);
        await this.publisher.run(async (tx, ev) => {
            await this.enforceLimit(tx, a);
            const { rows } = await tx.execute(sql `
        UPDATE import_jobs SET status = 'queued', progress = 0, error = NULL, error_code = NULL, report = NULL,
               created_page_ids = '{}', finished_at = NULL
         WHERE id = ${id} AND workspace_id = ${a.workspaceId} AND status = 'failed' RETURNING id`);
            if (!rows.length)
                throw new DomainError('JOB_NOT_RETRYABLE');
            ev.job(a.workspaceId, 'io.import', { importJobId: id });
        });
        return toImportDto((await getImportJob(this.db, a.workspaceId, id)));
    }
    /** IO-04·05 내보내기 시작 (page.export는 가드). 감사 로그 */
    async createExport(a, body) {
        const ws = a.workspaceId;
        const id = uuidv7();
        await this.publisher.run(async (tx, ev) => {
            await this.enforceLimit(tx, a);
            await tx.execute(sql `
        INSERT INTO export_jobs (id, workspace_id, user_id, kind, page_id, options)
        VALUES (${id}, ${ws}, ${a.userId}, ${body.kind}, ${body.pageId}, ${JSON.stringify(body.options)}::jsonb)`);
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'page.exported',
                targetType: 'page',
                targetId: body.pageId,
                data: { jobId: id, kind: body.kind, includeChildren: body.options.includeChildren },
            });
            ev.job(ws, 'io.export', { exportJobId: id });
        });
        return toExportDto((await getExportJob(this.db, ws, id)));
    }
    async retryExport(a, id) {
        const r = await this.ownExport(a, id);
        if (r.status !== 'failed' || !r.page_id)
            throw new DomainError('JOB_NOT_RETRYABLE');
        await this.perms.assert(a, 'page.export', r.page_id);
        await this.publisher.run(async (tx, ev) => {
            await this.enforceLimit(tx, a);
            const { rows } = await tx.execute(sql `
        UPDATE export_jobs SET status = 'queued', progress = 0, error = NULL, error_code = NULL, finished_at = NULL
         WHERE id = ${id} AND workspace_id = ${a.workspaceId} AND status = 'failed' RETURNING id`);
            if (!rows.length)
                throw new DomainError('JOB_NOT_RETRYABLE');
            ev.job(a.workspaceId, 'io.export', { exportJobId: id });
        });
        return toExportDto((await getExportJob(this.db, a.workspaceId, id)));
    }
    /** IO-06 다운로드: 만든 사람만, 결과 만료(24시간) 전까지 서명 URL */
    async download(a, id) {
        const r = await this.ownExport(a, id);
        const left = r.expires_at
            ? Math.floor((new Date(r.expires_at).getTime() - Date.now()) / 1000)
            : 0;
        if (r.status !== 'done' || !r.result_key || left <= 0)
            throw new DomainError('NOT_FOUND');
        const name = r.result_name ?? 'export';
        const contentType = name.endsWith('.pdf')
            ? 'application/pdf'
            : name.endsWith('.zip')
                ? 'application/zip'
                : 'text/markdown; charset=utf-8';
        const url = await this.storage.presignGet(r.result_key, {
            ttlSec: left,
            filename: name,
            inline: false,
            contentType,
        });
        return {
            url: this.signer.storageUrl(url),
            expiresAt: new Date(Date.now() + left * 1000).toISOString(),
        };
    }
};
IoService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(STORAGE)),
    __param(2, Inject(PermissionService)),
    __param(3, Inject(Publisher)),
    __param(4, Inject(PagesService)),
    __param(5, Inject(FilesService)),
    __param(6, Inject(CONNECTIONS)),
    __param(7, Inject(SIGNER)),
    __metadata("design:paramtypes", [Object, Object, PermissionService,
        Publisher,
        PagesService,
        FilesService, Object, Function])
], IoService);
export { IoService };
//# sourceMappingURL=io.service.js.map