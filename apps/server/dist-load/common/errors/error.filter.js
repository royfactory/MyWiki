var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
import { Catch, HttpException } from '@nestjs/common';
import { DomainError } from './domain-error.js';
let ErrorFilter = class ErrorFilter {
    catch(err, host) {
        const ctx = host.switchToHttp();
        const reply = ctx.getResponse();
        const req = ctx.getRequest();
        if (err instanceof DomainError) {
            if (err.headers)
                reply.headers(err.headers);
            return reply.status(err.status).send({
                error: {
                    code: err.code,
                    message: err.message,
                    ...(err.details ? { details: err.details } : {}),
                },
            });
        }
        if (err instanceof HttpException) {
            const status = err.getStatus();
            const code = status === 404
                ? 'NOT_FOUND'
                : status === 401
                    ? 'UNAUTHENTICATED'
                    : status === 429
                        ? 'RATE_LIMITED'
                        : status < 500
                            ? 'VALIDATION_FAILED'
                            : 'INTERNAL';
            return reply
                .status(status)
                .send({ error: { code, message: status === 404 ? '찾을 수 없습니다' : err.message } });
        }
        // fastify 본문 파싱 오류 등
        const fe = err;
        if (fe?.statusCode === 413)
            return reply
                .status(413)
                .send({ error: { code: 'FILE_TOO_LARGE', message: '요청 본문이 너무 큽니다' } });
        if (fe?.statusCode === 415)
            return reply
                .status(415)
                .send({ error: { code: 'FILE_TYPE_NOT_ALLOWED', message: '받지 않는 형식입니다' } });
        if (typeof fe?.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500)
            return reply
                .status(fe.statusCode)
                .send({ error: { code: 'VALIDATION_FAILED', message: '요청 값이 올바르지 않습니다' } });
        req.log.error({ err }, 'unhandled error');
        return reply
            .status(500)
            .send({ error: { code: 'INTERNAL', message: '서버 오류가 발생했습니다' } });
    }
};
ErrorFilter = __decorate([
    Catch()
], ErrorFilter);
export { ErrorFilter };
//# sourceMappingURL=error.filter.js.map