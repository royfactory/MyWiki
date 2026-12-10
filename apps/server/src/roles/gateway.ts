import { createServer } from 'node:http';
import { Redis } from 'ioredis';
import { handleOpsRequest } from '../common/infra/ops-http.js';
import { gatewayConnections, installRoleMetrics, redisErrors } from '../common/metrics/metrics.js';
import { PermissionService } from '../common/permission/permission.service.js';
import { Gateway } from '../realtime/gateway/gateway.js';
import type { RoleContext } from './context.js';

export async function createGatewayServer(
  { config, connections, version, logger }: RoleContext,
  opts: { heartbeatMs?: number; catchUpMs?: number } = {},
) {
  const server = createServer((req, res) => {
    handleOpsRequest(req, res, {
      role: 'gateway',
      version,
      conn: connections,
      basePrefixes: config.basePrefixes,
      metricsToken: config.LIBRO_METRICS_TOKEN,
    })
      .then((handled) => {
        if (!handled && !res.headersSent) res.writeHead(404).end();
      })
      .catch(() => res.writeHead(500).end());
  });
  const subscriber = new Redis(config.LIBRO_REDIS_URL, { maxRetriesPerRequest: null });
  subscriber.on('error', () => redisErrors.inc({ client: 'subscriber' }));
  const gateway = new Gateway({
    db: connections.db,
    redis: connections.redis,
    subscriber,
    perms: new PermissionService(connections.db, connections),
    logger,
    allowedOrigins: config.allowedOrigins,
    production: config.NODE_ENV === 'production',
    basePrefixes: config.basePrefixes,
    ...opts,
  });
  await gateway.attach(server);
  installRoleMetrics('gateway', version, connections.pool);
  gatewayConnections.setCollector(() => [[{}, gateway.connectionCount]]);
  const close = async () => {
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    subscriber.disconnect();
  };
  return { server, gateway, close };
}

export async function startGateway(ctx: RoleContext) {
  const { server, close } = await createGatewayServer(ctx);
  await new Promise<void>((r) =>
    server.listen(ctx.config.LIBRO_GATEWAY_PORT, ctx.config.LIBRO_BIND_HOST, r),
  );
  ctx.logger.info({ port: ctx.config.LIBRO_GATEWAY_PORT }, 'gateway listening');
  return close;
}
