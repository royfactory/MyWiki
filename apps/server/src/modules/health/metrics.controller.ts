import { Controller, Get, Headers, Inject, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Public } from '../../common/auth/decorators.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONFIG } from '../../common/infra/tokens.js';
import { METRICS_CONTENT_TYPE, metricsAuthorized, registry } from '../../common/metrics/metrics.js';
import type { Config } from '../../config.js';

/**
 * GET :<API 포트>/metrics (09 §4.2). 전역 접두사 `api/v1` 밖이라 LB가 넘기는 `{base}api/*`로는 닿지 않는다.
 * 권한 분류 public이지만 `Authorization: Bearer LIBRO_METRICS_TOKEN`이 맞을 때만 응답, 아니면(토큰 미설정 포함) 404
 */
@Controller()
export class MetricsController {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  @Public()
  @Get('metrics')
  async metrics(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    if (!metricsAuthorized(authorization, this.config.LIBRO_METRICS_TOKEN))
      throw new DomainError('NOT_FOUND');
    reply.header('content-type', METRICS_CONTENT_TYPE);
    return registry.render();
  }
}
