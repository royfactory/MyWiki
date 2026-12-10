import { CollabCommandResult } from '@libro/shared';
import { DomainError } from '../common/errors/domain-error.js';
/**
 * API → collab 내부 명령 클라이언트 (04 §6.4, ADR-10). API는 page_documents를 직접 쓰지 않는다.
 * 버전 복원·템플릿 적용·가져오기·블록 옮기기가 이것을 쓴다.
 */
export class CollabCommandClient {
    o;
    constructor(o) {
        this.o = o;
    }
    async send(pageId, command) {
        const r = await fetch(`${this.o.baseUrl.replace(/\/$/, '')}/internal/docs/${pageId}/commands`, {
            method: 'POST',
            headers: { authorization: `Bearer ${this.o.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(command),
            signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000),
        });
        if (r.status === 404)
            throw new DomainError('NOT_FOUND');
        if (!r.ok)
            throw new DomainError('SERVICE_UNAVAILABLE', `collab 명령 실패 (${r.status})`);
        return CollabCommandResult.parse(await r.json());
    }
}
//# sourceMappingURL=command-client.js.map