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
import { Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Put, Query, } from '@nestjs/common';
import { SetVerificationBody, VerificationListQuery, VerificationListResponse, VerificationMutationResponse, WorkspaceSettings, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, visibleClause } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { teamspaceAccess } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
import { blockHashes, loadVerification, toVerificationDto, verificationStatus, } from './verification.repo.js';
/** VRF-01·03 문서 검증 (04 §9.2) */
let VerificationsController = class VerificationsController {
    db;
    perms;
    publisher;
    users;
    constructor(db, perms, publisher, users) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.users = users;
    }
    /** 검증 (다시 검증하면 기준 내용·만료·알림 기록을 새로) */
    async verify(a, id, body) {
        const ws = a.workspaceId;
        const verifierId = (body.verifierId ?? a.userId).toLowerCase();
        if (verifierId !== a.userId) {
            const ok = await this.perms.userActive({ userId: verifierId, workspaceId: ws });
            if (!ok || !(await this.perms.pageRole({ userId: verifierId, workspaceId: ws }, id)))
                throw new DomainError('VALIDATION_FAILED', '이 페이지를 볼 수 있는 멤버만 검증자로 지정할 수 있습니다');
        }
        const { rows: w } = await this.db.execute(sql `SELECT settings FROM workspaces WHERE id = ${ws}`);
        const months = body.expiresInMonths ?? WorkspaceSettings.parse(w[0]?.settings ?? {}).reviewMonths;
        const { rows: d } = await this.db.execute(sql `SELECT content_json, content_hash FROM page_documents WHERE page_id = ${id}`);
        const blocks = blockHashes(d[0]?.content_json);
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            await tx.execute(sql `
        INSERT INTO page_verifications (page_id, workspace_id, verifier_id, verified_at, expires_at, content_hash_at_verify, modified_after, verified_blocks, notified_14d_at, notified_due_at)
        VALUES (${id}, ${ws}, ${verifierId}, now(), now() + make_interval(months => ${months}), ${d[0]?.content_hash ?? null}, false, ${JSON.stringify(blocks)}::jsonb, NULL, NULL)
        ON CONFLICT (page_id) DO UPDATE SET verifier_id = EXCLUDED.verifier_id, verified_at = EXCLUDED.verified_at, expires_at = EXCLUDED.expires_at,
          content_hash_at_verify = EXCLUDED.content_hash_at_verify, modified_after = false, verified_blocks = EXCLUDED.verified_blocks,
          notified_14d_at = NULL, notified_due_at = NULL`);
            await tx.execute(sql `UPDATE search_docs SET verified = true WHERE page_id = ${id}`);
            const v = await loadVerification(tx, this.users, ws, id);
            ev.emit(ws, 'verification.changed', { kind: 'pages', pageIds: [id] }, { pageId: id, verification: v });
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'page.verified',
                targetType: 'page',
                targetId: id,
                data: { verifierId, months },
            });
            return v;
        });
        return respond(VerificationMutationResponse, { verification: result, seq: events[0].seq });
    }
    async unverify(a, id) {
        const ws = a.workspaceId;
        const { events } = await this.publisher.run(async (tx, ev) => {
            const { rows } = await tx.execute(sql `DELETE FROM page_verifications WHERE workspace_id = ${ws} AND page_id = ${id} RETURNING page_id`);
            if (!rows.length)
                throw new DomainError('NOT_FOUND');
            await tx.execute(sql `UPDATE search_docs SET verified = false WHERE page_id = ${id}`);
            ev.emit(ws, 'verification.changed', { kind: 'pages', pageIds: [id] }, { pageId: id, verification: null });
            await audit(tx, {
                workspaceId: ws,
                actorId: a.userId,
                action: 'page.unverified',
                targetType: 'page',
                targetId: id,
                data: {},
            });
        });
        return respond(VerificationMutationResponse, { verification: null, seq: events[0].seq });
    }
    /** VRF-03 팀스페이스 검증 현황 (볼 수 있는 페이지만) */
    async list(a, tsId, q) {
        const ws = a.workspaceId;
        const acc = await teamspaceAccess(this.db, this.perms, a, tsId);
        if (!acc.canSeeContent)
            throw new DomainError('FORBIDDEN');
        const vis = await this.perms.visibility(a);
        const { rows } = await this.db.execute(sql `
      SELECT p.id, p.title, p.icon, p.kind, p.updated_at, v.verifier_id, v.verified_at, v.expires_at, v.modified_after
        FROM pages p LEFT JOIN page_verifications v ON v.page_id = p.id
       WHERE p.workspace_id = ${ws} AND p.teamspace_id = ${tsId} AND p.deleted_at IS NULL AND p.kind <> 'row' AND ${visibleClause('p', vis)}
       LIMIT 5000`);
        const counts = { verified: 0, expiring: 0, expired: 0, unverified: 0 };
        const all = rows.map((r) => {
            const status = r.verified_at ? verificationStatus(r.expires_at) : 'unverified';
            counts[status]++;
            return { r, status };
        });
        const sel = all.filter((x) => !q.status || x.status === q.status);
        const t = (x) => (x ? new Date(x).getTime() : Number.POSITIVE_INFINITY);
        sel.sort((x, y) => q.sort === 'title'
            ? x.r.title.localeCompare(y.r.title, 'ko')
            : q.sort === 'updated'
                ? t(y.r.updated_at) - t(x.r.updated_at)
                : t(x.r.expires_at) - t(y.r.expires_at) || x.r.title.localeCompare(y.r.title, 'ko'));
        const top = sel.slice(0, 500);
        const refs = await this.users.load(ws, top.map((x) => x.r.verifier_id));
        const teamspace = { id: acc.row.id, name: acc.row.name, icon: acc.row.icon };
        return respond(VerificationListResponse, {
            counts,
            items: top.map(({ r, status }) => ({
                page: { id: r.id, title: r.title, icon: r.icon, kind: r.kind, teamspace },
                status,
                verification: r.verified_at
                    ? toVerificationDto({
                        verifier_id: r.verifier_id,
                        verified_at: r.verified_at,
                        expires_at: r.expires_at,
                        modified_after: !!r.modified_after,
                    }, refs.get(r.verifier_id ?? '') ?? null)
                    : null,
            })),
        });
    }
};
__decorate([
    Perm('page.verify', { page: 'params.id' }),
    WriteLimit('verify'),
    Put('pages/:id/verification'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Body(new ZodPipe(SetVerificationBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], VerificationsController.prototype, "verify", null);
__decorate([
    Perm('page.verify', { page: 'params.id' }),
    WriteLimit('verify'),
    Delete('pages/:id/verification'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], VerificationsController.prototype, "unverify", null);
__decorate([
    Perm('member'),
    Get('teamspaces/:id/verifications'),
    __param(0, CurrentActor()),
    __param(1, Param('id', ParseUUIDPipe)),
    __param(2, Query(new ZodPipe(VerificationListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], VerificationsController.prototype, "list", null);
VerificationsController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(UserRefs)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        UserRefs])
], VerificationsController);
export { VerificationsController };
//# sourceMappingURL=verifications.controller.js.map