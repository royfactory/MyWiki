import type { WorkspaceRole } from '@libro/shared';

/** Access 토큰에서 나온 주체 */
export interface AuthUser {
  userId: string;
  sessionId: string;
}

/** 워크스페이스 활성 멤버로 확인된 주체 (권한 판단의 actor) */
export interface Actor extends AuthUser {
  workspaceId: string;
  workspaceRole: WorkspaceRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor?: Actor;
    /** rewriteUrl이 뗀 base path 접두사 (쿠키 Path 계산용) */
    basePrefix?: string | null;
  }
}
