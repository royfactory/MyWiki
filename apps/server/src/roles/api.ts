import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { LogController } from 'fastify';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../app.module.js';
import type { Config } from '../config.js';
import { redactUrl } from '../common/infra/logger.js';
import { runWithRequestContext, type RequestContext } from '../common/infra/request-context.js';
import { lifecycle } from '../common/infra/lifecycle.js';
import { installCompression } from '../common/infra/compress.js';
import { resolveBasePrefix, rewriteUrl, stripBasePath } from '../common/infra/base-path.js';
import { createStorage } from '../common/infra/providers.js';
import { configureResponseValidation } from '../common/validation/respond.js';
import { installRoleMetrics, observeHttp } from '../common/metrics/metrics.js';
import { AVATAR_MAX_BYTES, AVATAR_MIME_TYPES, DB_LIMITS } from '@libro/shared';
import type { RoleContext } from './context.js';
import { ensureBuiltinTemplates } from '../modules/templates/templates.controller.js';

const toTrustProxy = (v: Config['LIBRO_TRUST_PROXY']) =>
  typeof v === 'number' ? (_addr: string, hop: number) => hop < v : v;

/** API 앱 (실행과 통합 테스트가 같이 쓴다). 경로: {base}api/v1/… 와 /api/v1/… 모두 */
export async function createApiApp({ config, connections, version, logger }: RoleContext) {
  configureResponseValidation(config.NODE_ENV !== 'production');
  const prefixOf = new WeakMap<object, string | null>();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(config, connections, version, logger),
    new FastifyAdapter({
      loggerInstance: logger,
      trustProxy: toTrustProxy(config.LIBRO_TRUST_PROXY),
      bodyLimit: 1_048_576,
      logController: new LogController({ disableRequestLogging: true }),
      genReqId: () => randomUUID(),
      childLoggerFactory: (parent, _b, opts) => parent.child({}, opts),
      return503OnClosing: true,
      // UX-08 base path 접두사를 떼고 라우팅한다 (뗀 접두사는 쿠키 Path 계산에 쓴다)
      rewriteUrl(req: IncomingMessage | Http2ServerRequest) {
        const url = req.url ?? '/';
        const { prefix } = stripBasePath(url.split('?')[0]!, config.basePrefixes);
        prefixOf.set(req, prefix);
        return rewriteUrl(url, config.basePrefixes);
      },
    }),
    { logger: false },
  );
  const fastify = app.getHttpAdapter().getInstance();
  fastify.addHook('onRequest', (req, reply, done) => {
    // QA B4: 경로 접두사 → (믿을 수 있으면) X-Forwarded-Prefix. 서명 URL·쿠키·redirect가 모두 이 값을 쓴다
    req.basePrefix = resolveBasePrefix({
      pathPrefix: prefixOf.get(req.raw) ?? null,
      forwardedPrefix: req.headers['x-forwarded-prefix'],
      remoteAddress: req.raw.socket?.remoteAddress,
      trustProxy: config.LIBRO_TRUST_PROXY,
      allowed: config.basePrefixes,
    });
    const ctx: RequestContext = {
      requestId: String(req.id),
      ip: req.ip,
      basePrefix: req.basePrefix,
    };
    reply.header('x-request-id', ctx.requestId);
    runWithRequestContext(ctx, done);
  });
  fastify.addHook('onResponse', (req, reply, done) => {
    req.log.info(
      {
        req: { method: req.method, url: redactUrl(req.url) },
        res: { statusCode: reply.statusCode },
        ms: reply.elapsedTime,
      },
      'request',
    );
    // 09 §4.2 라벨은 라우트 템플릿만 (맞는 경로가 없으면 unmatched)
    observeHttp(req.method, req.routeOptions?.url, reply.statusCode, reply.elapsedTime);
    done();
  });
  fastify.addHook('onSend', (req, reply, payload, done) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    // req.protocol은 LIBRO_TRUST_PROXY가 믿는 프록시의 X-Forwarded-Proto를 따른다
    if (req.protocol === 'https')
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (lifecycle.draining) reply.header('connection', 'close');
    done(null, payload);
  });
  // QA3 NFR-01 JSON 응답 압축 (br·gzip, 1KB 이상, 인증 경로 제외)
  installCompression(fastify);
  // AUTH-04 PUT /me/avatar: 이미지 바이트 그대로 (5MB)
  // DB-08 CSV 가져오기: 본문 = CSV 바이트 (50MB)
  fastify.addContentTypeParser(
    ['text/csv'],
    { parseAs: 'buffer', bodyLimit: DB_LIMITS.csvMaxBytes },
    (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
      done(null, body),
  );
  fastify.addContentTypeParser(
    [...AVATAR_MIME_TYPES],
    { parseAs: 'buffer', bodyLimit: AVATAR_MAX_BYTES },
    (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
      done(null, body),
  );
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    // ADM-05 HSTS는 HTTPS 요청에만 (아래 onSend). http 개발 서버에서 보내면 의미가 없고 혼란만 준다
    hsts: false,
    referrerPolicy: { policy: 'no-referrer' },
  });
  // 09 §4.2 /metrics는 운영 포트 규칙대로 포트 바로 아래 (LB가 넘기는 {base}api/* 밖)
  app.setGlobalPrefix('api/v1', { exclude: [{ path: 'metrics', method: RequestMethod.GET }] });
  installRoleMetrics('api', version, connections.pool);
  app.enableCors({ origin: config.allowedOrigins, credentials: true });
  return app;
}

export async function startApi(ctx: RoleContext) {
  if (ctx.config.NODE_ENV !== 'production')
    await createStorage(ctx.config)
      .ensureBucket(ctx.config.allowedOrigins)
      .catch((err: unknown) => ctx.logger.warn({ err }, 'storage bucket/cors setup skipped'));
  // TPL-01 기본 템플릿을 코드 정의와 맞춘다 (모든 워크스페이스)
  await ensureBuiltinTemplates(ctx.connections.db).catch((err: unknown) =>
    ctx.logger.warn({ err }, 'builtin templates sync failed'),
  );
  const app = await createApiApp(ctx);
  await app.listen(ctx.config.LIBRO_API_PORT, ctx.config.LIBRO_BIND_HOST);
  ctx.logger.info({ port: ctx.config.LIBRO_API_PORT }, 'api listening');
  return () => app.close();
}
