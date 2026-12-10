import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import { LogController } from 'fastify';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../app.module.js';
import { redactUrl } from '../common/infra/logger.js';
import { runWithRequestContext } from '../common/infra/request-context.js';
import { lifecycle } from '../common/infra/lifecycle.js';
import { rewriteUrl, stripBasePath } from '../common/infra/base-path.js';
import { createStorage } from '../common/infra/providers.js';
import { configureResponseValidation } from '../common/validation/respond.js';
import { AVATAR_MAX_BYTES, AVATAR_MIME_TYPES, DB_LIMITS } from '@libro/shared';
import { ensureBuiltinTemplates } from '../modules/templates/templates.controller.js';
const toTrustProxy = (v) => typeof v === 'number' ? (_addr, hop) => hop < v : v;
/** API 앱 (실행과 통합 테스트가 같이 쓴다). 경로: {base}api/v1/… 와 /api/v1/… 모두 */
export async function createApiApp({ config, connections, version, logger }) {
    configureResponseValidation(config.NODE_ENV !== 'production');
    const prefixOf = new WeakMap();
    const app = await NestFactory.create(AppModule.register(config, connections, version, logger), new FastifyAdapter({
        loggerInstance: logger,
        trustProxy: toTrustProxy(config.LIBRO_TRUST_PROXY),
        bodyLimit: 1_048_576,
        logController: new LogController({ disableRequestLogging: true }),
        genReqId: () => randomUUID(),
        childLoggerFactory: (parent, _b, opts) => parent.child({}, opts),
        return503OnClosing: true,
        // UX-08 base path 접두사를 떼고 라우팅한다 (뗀 접두사는 쿠키 Path 계산에 쓴다)
        rewriteUrl(req) {
            const url = req.url ?? '/';
            const { prefix } = stripBasePath(url.split('?')[0], config.basePrefixes);
            prefixOf.set(req, prefix);
            return rewriteUrl(url, config.basePrefixes);
        },
    }), { logger: false });
    const fastify = app.getHttpAdapter().getInstance();
    fastify.addHook('onRequest', (req, reply, done) => {
        req.basePrefix = prefixOf.get(req.raw) ?? null;
        const ctx = {
            requestId: String(req.id),
            ip: req.ip,
            basePrefix: req.basePrefix,
        };
        reply.header('x-request-id', ctx.requestId);
        runWithRequestContext(ctx, done);
    });
    fastify.addHook('onResponse', (req, reply, done) => {
        req.log.info({
            req: { method: req.method, url: redactUrl(req.url) },
            res: { statusCode: reply.statusCode },
            ms: reply.elapsedTime,
        }, 'request');
        done();
    });
    fastify.addHook('onSend', (req, reply, payload, done) => {
        if (!reply.hasHeader('cache-control'))
            reply.header('cache-control', 'no-store');
        // req.protocol은 LIBRO_TRUST_PROXY가 믿는 프록시의 X-Forwarded-Proto를 따른다
        if (req.protocol === 'https')
            reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
        if (lifecycle.draining)
            reply.header('connection', 'close');
        done(null, payload);
    });
    // AUTH-04 PUT /me/avatar: 이미지 바이트 그대로 (5MB)
    // DB-08 CSV 가져오기: 본문 = CSV 바이트 (50MB)
    fastify.addContentTypeParser(['text/csv'], { parseAs: 'buffer', bodyLimit: DB_LIMITS.csvMaxBytes }, (_req, body, done) => done(null, body));
    fastify.addContentTypeParser([...AVATAR_MIME_TYPES], { parseAs: 'buffer', bodyLimit: AVATAR_MAX_BYTES }, (_req, body, done) => done(null, body));
    await app.register(cookie);
    await app.register(helmet, {
        contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
        crossOriginResourcePolicy: { policy: 'same-site' },
        // ADM-05 HSTS는 HTTPS 요청에만 (아래 onSend). http 개발 서버에서 보내면 의미가 없고 혼란만 준다
        hsts: false,
        referrerPolicy: { policy: 'no-referrer' },
    });
    app.setGlobalPrefix('api/v1');
    app.enableCors({ origin: config.allowedOrigins, credentials: true });
    return app;
}
export async function startApi(ctx) {
    if (ctx.config.NODE_ENV !== 'production')
        await createStorage(ctx.config)
            .ensureBucket(ctx.config.allowedOrigins)
            .catch((err) => ctx.logger.warn({ err }, 'storage bucket/cors setup skipped'));
    // TPL-01 기본 템플릿을 코드 정의와 맞춘다 (모든 워크스페이스)
    await ensureBuiltinTemplates(ctx.connections.db).catch((err) => ctx.logger.warn({ err }, 'builtin templates sync failed'));
    const app = await createApiApp(ctx);
    await app.listen(ctx.config.LIBRO_API_PORT, ctx.config.LIBRO_BIND_HOST);
    ctx.logger.info({ port: ctx.config.LIBRO_API_PORT }, 'api listening');
    return () => app.close();
}
//# sourceMappingURL=api.js.map