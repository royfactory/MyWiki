/** 작업 실패 (worker가 작업에 code·message를 남기고 사용자에게 알린다 — 러너 재시도 대상이 아님) */
export class IoFailure extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'IoFailure';
    }
}
//# sourceMappingURL=io-errors.js.map