import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Database } from '@libro/db';
import {
  isPageAction,
  isWorkspaceAction,
  workspaceActionAllowed,
  WorkspaceSettings,
  type WorkspaceRole,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { CONNECTIONS, DB } from '../infra/tokens.js';
import type { Connections } from '../infra/connections.js';
import { limitWrite, WRITE_LIMIT_META, type WriteLimitScope } from '../rate-limit/rate-limit.js';
import type { Actor } from './context.js';
import { DomainError } from '../errors/domain-error.js';
import { setRequestContext } from '../infra/request-context.js';
import { PermissionService } from '../permission/permission.service.js';
import { teamspaceAccess } from '../../modules/teamspaces/teamspace.repo.js';
import { PERM_META, type PageRef, type PermMeta } from './decorators.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

/**
 * 전역 가드 (PERM-06): 인증 → 워크스페이스 멤버십 → 경로 분류별 권한.
 * 분류(@Perm/@Public)가 없는 경로는 거부한다(500) — all-routes 테스트가 미리 잡는다.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  /** @WriteLimit 경로: 권한을 통과한 뒤 사용자별 한도 (보안 낮음 8) */
  private async limit(ctx: ExecutionContext, userId: string) {
    const scope = this.reflector.getAllAndOverride<WriteLimitScope | undefined>(WRITE_LIMIT_META, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (scope) await limitWrite(this.conn.redis, scope, userId);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<PermMeta | undefined>(PERM_META, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!meta) throw new DomainError('INTERNAL', '권한 분류가 없는 경로입니다');
    if (meta.access === 'public') return true;
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new DomainError('UNAUTHENTICATED');
    const claims = await this.tokens.verifyAccess(header.slice(7));
    if (!claims || !(await this.sessions.isActive(claims.sessionId)))
      throw new DomainError('UNAUTHENTICATED');
    // MVP는 워크스페이스 하나(WS-01): 사용자의 활성 멤버십 중 가장 먼저 가입한 곳
    const { rows } = await this.db.execute<{
      workspace_id: string;
      role: WorkspaceRole;
      settings: unknown;
    }>(sql`
      SELECT m.workspace_id, m.role, w.settings FROM workspace_members m
        JOIN users u ON u.id = m.user_id JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ${claims.userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL
       ORDER BY m.joined_at LIMIT 1`);
    const m = rows[0];
    if (!m) throw new DomainError('UNAUTHENTICATED');
    const actor = { ...claims, workspaceId: m.workspace_id, workspaceRole: m.role };
    req.actor = actor;
    setRequestContext({ userId: actor.userId, workspaceId: actor.workspaceId });
    const ok = await this.authorize(req, actor, meta, m.settings);
    await this.limit(ctx, actor.userId);
    return ok;
  }

  private async authorize(
    req: FastifyRequest,
    actor: Actor,
    meta: PermMeta,
    rawSettings: unknown,
  ): Promise<boolean> {
    const { access } = meta;
    if (access === 'self' || access === 'member') return true;
    if (isPageAction(access)) {
      const pageId = pick(req, meta.page);
      if (typeof pageId !== 'string') throw new DomainError('NOT_FOUND');
      await this.perms.assert(actor, access, pageId);
      return true;
    }
    if (isWorkspaceAction(access)) {
      const settings = WorkspaceSettings.parse(rawSettings ?? {});
      const tsId = meta.teamspace ? pick(req, meta.teamspace) : undefined;
      if (meta.teamspace) {
        // 팀스페이스 대상: 존재가 안 보이면 404, 보이지만 안 되면 403 (03 §19.2)
        if (typeof tsId !== 'string') throw new DomainError('NOT_FOUND');
        const acc = await teamspaceAccess(this.db, this.perms, actor, tsId, {
          teamspaceCreation: settings.teamspaceCreation,
        });
        if (!acc.allowed(access)) throw new DomainError('FORBIDDEN');
        return true;
      }
      const ok = workspaceActionAllowed(access, {
        workspaceRole: actor.workspaceRole,
        teamspaceCreation: settings.teamspaceCreation,
      });
      if (!ok) throw new DomainError('FORBIDDEN');
      return true;
    }
    throw new DomainError('INTERNAL', `알 수 없는 권한 분류: ${String(access)}`);
  }
}

function pick(req: FastifyRequest, ref: PageRef | undefined): unknown {
  if (!ref) return undefined;
  const [where, name] = ref.split('.', 2) as ['params' | 'body' | 'query', string];
  const src = (where === 'params' ? req.params : where === 'query' ? req.query : req.body) as
    Record<string, unknown> | undefined;
  return src?.[name];
}
