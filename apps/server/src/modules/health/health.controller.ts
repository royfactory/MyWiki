import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { HealthResponse } from '@libro/shared';
import type { FastifyReply } from 'fastify';
import { Public } from '../../common/auth/decorators.js';
import type { Connections } from '../../common/infra/connections.js';
import { liveness, readiness } from '../../common/infra/health.js';
import { CONNECTIONS, VERSION } from '../../common/infra/tokens.js';

/** GET {base}/api/v1/healthz · /readyz (04 §11.4, 권한 분류 public) */
@Controller()
export class HealthController {
  constructor(
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(VERSION) private readonly version: string,
  ) {}

  @Public()
  @Get('healthz')
  healthz(): HealthResponse {
    return liveness('api', this.version);
  }

  @Public()
  @Get('readyz')
  async readyz(@Res({ passthrough: true }) reply: FastifyReply): Promise<HealthResponse> {
    const r = await readiness('api', this.version, this.conn);
    if (r.status !== 'ok') reply.status(503);
    return r;
  }
}
