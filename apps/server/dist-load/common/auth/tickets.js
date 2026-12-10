import { randomBytes } from 'node:crypto';
import { TIMINGS } from '@libro/shared';
const key = (kind, id) => `ticket:${kind}:${id}`;
export async function issueTicket(redis, kind, payload) {
    const ticket = randomBytes(24).toString('base64url');
    const ttlSec = Math.ceil(TIMINGS.ticketTtlMs / 1000);
    await redis.set(key(kind, ticket), JSON.stringify(payload), 'EX', ttlSec);
    return { ticket, expiresAt: new Date(Date.now() + ttlSec * 1000) };
}
/** 한 번만 쓸 수 있다 (GETDEL). 형식이 이상하면 Redis를 보지 않는다 */
export async function consumeTicket(redis, kind, ticket) {
    if (!ticket || !/^[A-Za-z0-9_-]{20,64}$/.test(ticket))
        return null;
    const raw = await redis.getdel(key(kind, ticket));
    if (!raw)
        return null;
    try {
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=tickets.js.map