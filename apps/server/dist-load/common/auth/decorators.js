import { createParamDecorator, SetMetadata } from '@nestjs/common';
import { DomainError } from '../errors/domain-error.js';
export const PERM_META = 'libro:perm';
/**
 * 경로 권한 분류 (PERM-06). 모든 경로에 @Perm 또는 @Public이 있어야 한다 — 없으면 가드가 500, all-routes 테스트 실패.
 * - @Perm('self') 로그인한 사용자 자신의 데이터
 * - @Perm('member') 워크스페이스 활성 멤버 (목록은 visibleClause)
 * - @Perm('page.edit', { page: 'params.id' }) 페이지 액션: 볼 수 없으면 404, 볼 수 있지만 역할 부족이면 403
 * - @Perm('workspace.manage') 워크스페이스 액션
 */
export const Perm = (access, opts = {}) => SetMetadata(PERM_META, { access, ...opts });
/** 인증 없이 쓰는 경로 (헬스, 로그인, 토큰 갱신) */
export const Public = () => SetMetadata(PERM_META, { access: 'public' });
export const CurrentActor = createParamDecorator((_, ctx) => {
    const actor = ctx.switchToHttp().getRequest().actor;
    if (!actor)
        throw new DomainError('UNAUTHENTICATED');
    return actor;
});
//# sourceMappingURL=decorators.js.map