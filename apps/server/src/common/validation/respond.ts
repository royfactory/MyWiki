import type { z } from 'zod';

let strict = true;
/** 개발·테스트에서는 응답도 계약(Zod)으로 검증한다 (04 §9.1). 운영에서는 그대로 돌려준다 */
export function configureResponseValidation(enabled: boolean) {
  strict = enabled;
}
export function respond<S extends z.ZodType>(schema: S, value: z.input<S>): z.infer<S> {
  return strict ? schema.parse(value) : (value as z.infer<S>);
}
