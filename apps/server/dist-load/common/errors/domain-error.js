import { ERROR_CODES, ERROR_MESSAGES } from '@libro/shared';
/** 도메인 오류. ErrorFilter가 { error: { code, message, details } }로 바꾼다 (04 §9.1) */
export class DomainError extends Error {
    code;
    details;
    headers;
    status;
    constructor(code, message, details, headers) {
        super(message ?? ERROR_MESSAGES[code] ?? code);
        this.code = code;
        this.details = details;
        this.headers = headers;
        this.status = ERROR_CODES[code];
    }
}
/** 권한이 없을 때도 리소스가 있는지 숨긴다 (PERM-06) */
export const notFound = () => new DomainError('NOT_FOUND');
//# sourceMappingURL=domain-error.js.map