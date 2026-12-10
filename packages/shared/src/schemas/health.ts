import { z } from 'zod';

/** 04 §3.1 서버 역할 */
export const ServerRole = z.enum(['api', 'gateway', 'collab', 'worker']);
export type ServerRole = z.infer<typeof ServerRole>;

export const DependencyStatus = z.enum(['up', 'down']);

/** GET {base}/api/v1/healthz (살아 있음) · /readyz (DB·Redis), 다른 역할은 각 포트 /healthz · /readyz */
export const HealthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  role: ServerRole,
  version: z.string(),
  checks: z.record(z.string(), DependencyStatus),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
