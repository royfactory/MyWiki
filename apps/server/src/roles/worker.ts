import { createServer, type Server } from 'node:http';
import { handleOpsRequest } from '../common/infra/ops-http.js';
import { installJobQueueMetrics, installRoleMetrics } from '../common/metrics/metrics.js';
import { createConvert, createMail, createStorage } from '../common/infra/providers.js';
import { cleanupIoResults } from '../jobs/io.js';
import { PermissionService } from '../common/permission/permission.service.js';
import { UrlSigner } from '../common/security/url-signer.js';
import { CollabCommandClient } from '../collab/command-client.js';
import { createEditorProcessor } from '../collab/document-processor.js';
import { PagesService } from '../modules/pages/pages.service.js';
import { CsvService } from '../modules/databases/csv.service.js';
import { DatabasesService } from '../modules/databases/databases.service.js';
import { UserRefs } from '../modules/users/user-refs.js';
import { Publisher } from '../realtime/publisher/publisher.js';
import { baseCronTasks, CronScheduler, m3CronTasks } from '../jobs/cron.js';
import { sendEmailDigests } from '../jobs/email.js';
import { createJobHandlers } from '../jobs/handlers.js';
import { JobRunner } from '../jobs/runner.js';
import type { RoleContext } from './context.js';

/** jobs 러너 (worker 역할과 통합 테스트가 같이 쓴다) */
export function createJobRunner({ config, connections, logger }: RoleContext) {
  const mail = createMail(config);
  const storage = createStorage(config);
  const publisher = new Publisher(connections.db, connections);
  const perms = new PermissionService(connections.db, connections);
  const users = new UserRefs(connections.db, new UrlSigner(config));
  const pages = new PagesService(
    connections.db,
    perms,
    publisher,
    users,
    new CollabCommandClient({
      baseUrl: config.LIBRO_COLLAB_INTERNAL_URL,
      token: config.LIBRO_INTERNAL_TOKEN,
    }),
    createEditorProcessor({ origins: config.allowedOrigins }),
    config,
  );
  const processor = createEditorProcessor({ origins: config.allowedOrigins });
  const collab = new CollabCommandClient({
    baseUrl: config.LIBRO_COLLAB_INTERNAL_URL,
    token: config.LIBRO_INTERNAL_TOKEN,
  });
  const dbs = new DatabasesService(
    connections.db,
    perms,
    publisher,
    users,
    pages,
    collab,
    processor,
  );
  const csv = new CsvService(
    connections.db,
    perms,
    publisher,
    pages,
    dbs,
    users,
    storage,
    connections,
    processor,
  );
  const convert = createConvert(config);
  const handlers = createJobHandlers({
    mail,
    logger,
    db: connections.db,
    storage,
    publisher,
    pages,
    redis: connections.redis,
    perms,
    users,
    dbs,
    csv,
    // IO-01~06 (PDF는 Playwright Chromium, 처음 쓸 때 띄운다)
    io: {
      db: connections.db,
      storage,
      publisher,
      perms,
      pages,
      users,
      processor,
      collab,
      convert,
      logger,
      appUrl: `${config.LIBRO_WEB_ORIGIN}${config.LIBRO_BASE_PATH}`,
    },
  });
  const runner = new JobRunner({
    db: connections.db,
    blocking: connections.redis.duplicate(),
    handlers,
    logger,
  });
  // 09 §4.2 큐 길이·dead 수 (종류별)
  installJobQueueMetrics(connections.pool, Object.keys(handlers));
  return { runner, mail, storage, perms, publisher, convert };
}

export async function startWorker(ctx: RoleContext) {
  const { runner, mail, perms, storage, publisher, convert } = createJobRunner(ctx);
  installRoleMetrics('worker', ctx.version, ctx.connections.pool);
  runner.start();
  const cron = new CronScheduler({ pool: ctx.connections.pool, logger: ctx.logger });
  cron.start([
    ...baseCronTasks(ctx.connections.pool),
    // NOTI-03 이메일 알림 묶음 (1분)
    {
      name: 'email-digest',
      everyMs: 60_000,
      run: () =>
        sendEmailDigests({
          db: ctx.connections.db,
          perms,
          mail,
          logger: ctx.logger,
          appUrl: `${ctx.config.LIBRO_WEB_ORIGIN}${ctx.config.LIBRO_BASE_PATH}`,
        }),
    },
    // IO-06 내보내기 결과·가져오기 원본 24시간 정리 (매시)
    {
      name: 'io-cleanup',
      everyMs: 60 * 60_000,
      run: () =>
        cleanupIoResults({ db: ctx.connections.db, storage, redis: ctx.connections.redis }),
    },
    ...m3CronTasks({
      db: ctx.connections.db,
      redis: ctx.connections.redis,
      perms,
      storage,
      publisher,
      logger: ctx.logger,
    }),
  ]);
  let ops: Server | undefined;
  if (ctx.config.LIBRO_WORKER_PORT > 0) {
    ops = createServer((req, res) => {
      handleOpsRequest(req, res, {
        role: 'worker',
        version: ctx.version,
        conn: ctx.connections,
        basePrefixes: ctx.config.basePrefixes,
        metricsToken: ctx.config.LIBRO_METRICS_TOKEN,
      })
        .then((h) => {
          if (!h && !res.headersSent) res.writeHead(404).end();
        })
        .catch(() => res.writeHead(500).end());
    });
    await new Promise<void>((r) =>
      ops!.listen(ctx.config.LIBRO_WORKER_PORT, ctx.config.LIBRO_BIND_HOST, r),
    );
  }
  ctx.logger.info({ port: ctx.config.LIBRO_WORKER_PORT }, 'worker ready');
  return async () => {
    await cron.stop();
    await runner.stop();
    await mail.close();
    await convert.close();
    if (ops) await new Promise<void>((r) => ops!.close(() => r()));
  };
}
