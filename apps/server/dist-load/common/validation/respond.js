let strict = true;
/** 개발·테스트에서는 응답도 계약(Zod)으로 검증한다 (04 §9.1). 운영에서는 그대로 돌려준다 */
export function configureResponseValidation(enabled) {
    strict = enabled;
}
export function respond(schema, value) {
    return strict ? schema.parse(value) : value;
}
//# sourceMappingURL=respond.js.map