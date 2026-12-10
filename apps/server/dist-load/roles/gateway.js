import { createServer } from 'node:http';
import { Redis } from 'ioredis';
import { handleOpsRequest } from '../common/infra/ops-http.js';
import { PermissionService } from '../common/permission/permission.service.js';
import { Gateway } from '../realtime/gateway/gateway.js';
export async function createGatewayServer({ config, connections, version, logger }, opts = {}) {
    const server = createServer((req, res) => {
        handleOpsRequest(req, res, {
            role: 'gateway',
            version,
            conn: connections,
            basePrefixes: config.basePrefixes,
        })
            .then((handled) => {
            if (!handled && !res.headersSent)
                res.writeHead(404).end();
        })
            .catch(() => res.writeHead(500).end());
    });
    const subscriber = new Redis(config.LIBRO_REDIS_URL, { maxRetriesPerRequest: null });
    subscriber.on('error', () => { });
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
    const close = async () => {
        await gateway.close();
        server.closeAllConnections();
        await new Promise((r) => server.close(() => r()));
        subscriber.disconnect();
    };
    return { server, gateway, close };
}
export async function startGateway(ctx) {
    const { server, close } = await createGatewayServer(ctx);
    await new Promise((r) => server.listen(ctx.config.LIBRO_GATEWAY_PORT, ctx.config.LIBRO_BIND_HOST, r));
    ctx.logger.info({ port: ctx.config.LIBRO_GATEWAY_PORT }, 'gateway listening');
    return close;
}
//# sourceMappingURL=gateway.js.map