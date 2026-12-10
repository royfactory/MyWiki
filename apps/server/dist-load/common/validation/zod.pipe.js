import { DomainError } from '../errors/domain-error.js';
/** @Body(new ZodPipe(Schema)) — 계약은 @libro/shared Zod */
export class ZodPipe {
    schema;
    constructor(schema) {
        this.schema = schema;
    }
    transform(value) {
        const r = this.schema.safeParse(value ?? {});
        if (r.success)
            return r.data;
        throw new DomainError('VALIDATION_FAILED', undefined, {
            issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
    }
}
//# sourceMappingURL=zod.pipe.js.map