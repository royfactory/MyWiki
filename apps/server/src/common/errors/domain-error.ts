import { ERROR_CODES, ERROR_MESSAGES, type ErrorCode } from '@libro/shared';

/** 도메인 오류. ErrorFilter가 { error: { code, message, details } }로 바꾼다 (04 §9.1) */
export class DomainError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details?: Record<string, unknown>,
    readonly headers?: Record<string, string>,
  ) {
    super(message ?? ERROR_MESSAGES[code] ?? code);
    this.status = ERROR_CODES[code];
  }
}

/** 권한이 없을 때도 리소스가 있는지 숨긴다 (PERM-06) */
export const notFound = () => new DomainError('NOT_FOUND');
