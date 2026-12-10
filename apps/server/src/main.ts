import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { ServerRole } from '@libro/shared';
import { configWarnings, loadConfig } from './config.js';
import { createConnections } from './common/infra/connections.js';
import { createLogger } from './common/infra/logger.js';
import { lifecycle } from './common/infra/lifecycle.js';
import type { RoleContext, Stop } from './roles/context.js';

// 하나의 코드, 역할 4개 (04 §3.1): node dist/main.js --role=api|gateway|collab|worker
const { values } = parseArgs({ options: { role: { type: 'string', default: 'api' } } });
const role = ServerRole.parse(values.role);
let config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const logger = createLogger(role, config.LIBRO_LOG_LEVEL);
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

for (const w of configWarnings(config)) logger.warn({ config: true }, w);

process.on('unhandledRejection', (reason) =>
  logger.error({ err: reason }, 'unhandled promise rejection'),
);

const ctx: RoleContext = { config, connections: createConnections(config), version, logger };
const starters: Record<ServerRole, () => Promise<Stop>> = {
  api: async () => (await import('./roles/api.js')).startApi(ctx),
  gateway: async () => (await import('./roles/gateway.js')).startGateway(ctx),
  collab: async () => (await import('./roles/collab.js')).startCollab(ctx),
  worker: async () => (await import('./roles/worker.js')).startWorker(ctx),
};
const stop = await starters[role]();

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    lifecycle.startDraining();
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    try {
      await stop();
      await ctx.connections.close();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'shutdown failed');
      process.exit(1);
    }
  });
}
