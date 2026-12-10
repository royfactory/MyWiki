import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DomainError } from './domain-error.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const req = ctx.getRequest<FastifyRequest>();
    if (err instanceof DomainError) {
      if (err.headers) reply.headers(err.headers);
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
      const code =
        status === 404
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
    const fe = err as { statusCode?: number; code?: string };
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
}
