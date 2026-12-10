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
import { Reflector } from '@nestjs/core';
import { isPageAction, isWorkspaceAction, workspaceActionAllowed, WorkspaceSettings, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CONNECTIONS, DB } from '../infra/tokens.js';
import { limitWrite, WRITE_LIMIT_META } from '../rate-limit/rate-limit.js';
import { DomainError } from '../errors/domain-error.js';
import { setRequestContext } from '../infra/request-context.js';
import { PermissionService } from '../permission/permission.service.js';
import { teamspaceAccess } from '../../modules/teamspaces/teamspace.repo.js';
import { PERM_META } from './decorators.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';
/**
 * 전역 가드 (PERM-06): 인증 → 워크스페이스 멤버십 → 경로 분류별 권한.
 * 분류(@Perm/@Public)가 없는 경로는 거부한다(500) — all-routes 테스트가 미리 잡는다.
 */
let AccessGuard = class AccessGuard {
    reflector;
    tokens;
    sessions;
    perms;
    db;
    conn;
    constructor(reflector, tokens, sessions, perms, db, conn) {
        this.reflector = reflector;
        this.tokens = tokens;
        this.sessions = sessions;
        this.perms = perms;
        this.db = db;
        this.conn = conn;
    }
    /** @WriteLimit 경로: 권한을 통과한 뒤 사용자별 한도 (보안 낮음 8) */
    async limit(ctx, userId) {
        const scope = this.reflector.getAllAndOverride(WRITE_LIMIT_META, [ctx.getHandler(), ctx.getClass()]);
        if (scope)
            await limitWrite(this.conn.redis, scope, userId);
    }
    async canActivate(ctx) {
        const meta = this.reflector.getAllAndOverride(PERM_META, [
            ctx.getHandler(),
            ctx.getClass(),
        ]);
        if (!meta)
            throw new DomainError('INTERNAL', '권한 분류가 없는 경로입니다');
        if (meta.access === 'public')
            return true;
        const req = ctx.switchToHttp().getRequest();
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer '))
            throw new DomainError('UNAUTHENTICATED');
        const claims = await this.tokens.verifyAccess(header.slice(7));
        if (!claims || !(await this.sessions.isActive(claims.sessionId)))
            throw new DomainError('UNAUTHENTICATED');
        // MVP는 워크스페이스 하나(WS-01): 사용자의 활성 멤버십 중 가장 먼저 가입한 곳
        const { rows } = await this.db.execute(sql `
      SELECT m.workspace_id, m.role, w.settings FROM workspace_members m
        JOIN users u ON u.id = m.user_id JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ${claims.userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL
       ORDER BY m.joined_at LIMIT 1`);
        const m = rows[0];
        if (!m)
            throw new DomainError('UNAUTHENTICATED');
        const actor = { ...claims, workspaceId: m.workspace_id, workspaceRole: m.role };
        req.actor = actor;
        setRequestContext({ userId: actor.userId, workspaceId: actor.workspaceId });
        const ok = await this.authorize(req, actor, meta, m.settings);
        await this.limit(ctx, actor.userId);
        return ok;
    }
    async authorize(req, actor, meta, rawSettings) {
        const { access } = meta;
        if (access === 'self' || access === 'member')
            return true;
        if (isPageAction(access)) {
            const pageId = pick(req, meta.page);
            if (typeof pageId !== 'string')
                throw new DomainError('NOT_FOUND');
            await this.perms.assert(actor, access, pageId);
            return true;
        }
        if (isWorkspaceAction(access)) {
            const settings = WorkspaceSettings.parse(rawSettings ?? {});
            const tsId = meta.teamspace ? pick(req, meta.teamspace) : undefined;
            if (meta.teamspace) {
                // 팀스페이스 대상: 존재가 안 보이면 404, 보이지만 안 되면 403 (03 §19.2)
                if (typeof tsId !== 'string')
                    throw new DomainError('NOT_FOUND');
                const acc = await teamspaceAccess(this.db, this.perms, actor, tsId, {
                    teamspaceCreation: settings.teamspaceCreation,
                });
                if (!acc.allowed(access))
                    throw new DomainError('FORBIDDEN');
                return true;
            }
            const ok = workspaceActionAllowed(access, {
                workspaceRole: actor.workspaceRole,
                teamspaceCreation: settings.teamspaceCreation,
            });
            if (!ok)
                throw new DomainError('FORBIDDEN');
            return true;
        }
        throw new DomainError('INTERNAL', `알 수 없는 권한 분류: ${String(access)}`);
    }
};
AccessGuard = __decorate([
    Injectable(),
    __param(0, Inject(Reflector)),
    __param(1, Inject(TokenService)),
    __param(2, Inject(SessionService)),
    __param(3, Inject(PermissionService)),
    __param(4, Inject(DB)),
    __param(5, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Reflector,
        TokenService,
        SessionService,
        PermissionService, Object, Object])
], AccessGuard);
export { AccessGuard };
function pick(req, ref) {
    if (!ref)
        return undefined;
    const [where, name] = ref.split('.', 2);
    const src = (where === 'params' ? req.params : where === 'query' ? req.query : req.body);
    return src?.[name];
}
//# sourceMappingURL=access.guard.js.map