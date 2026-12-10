import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { RouteAccess } from '@libro/shared';
import type { FastifyRequest } from 'fastify';
import { DomainError } from '../errors/domain-error.js';
import type { Actor } from './context.js';

export const PERM_META = 'libro:perm';

/** 페이지 ID를 찾는 위치 (페이지 액션일 때) */
export type PageRef = `params.${string}` | `body.${string}` | `query.${string}`;
export interface PermMeta {
  access: RouteAccess;
  page?: PageRef;
  /** 팀스페이스 액션일 때 팀스페이스 ID 위치 */
  teamspace?: PageRef;
}

/**
 * 경로 권한 분류 (PERM-06). 모든 경로에 @Perm 또는 @Public이 있어야 한다 — 없으면 가드가 500, all-routes 테스트 실패.
 * - @Perm('self') 로그인한 사용자 자신의 데이터
 * - @Perm('member') 워크스페이스 활성 멤버 (목록은 visibleClause)
 * - @Perm('page.edit', { page: 'params.id' }) 페이지 액션: 볼 수 없으면 404, 볼 수 있지만 역할 부족이면 403
 * - @Perm('workspace.manage') 워크스페이스 액션
 */
export const Perm = (
  access: Exclude<RouteAccess, 'public'>,
  opts: { page?: PageRef; teamspace?: PageRef } = {},
) => SetMetadata(PERM_META, { access, ...opts } satisfies PermMeta);

/** 인증 없이 쓰는 경로 (헬스, 로그인, 토큰 갱신) */
export const Public = () => SetMetadata(PERM_META, { access: 'public' } satisfies PermMeta);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<FastifyRequest>().actor;
  if (!actor) throw new DomainError('UNAUTHENTICATED');
  return actor;
});
