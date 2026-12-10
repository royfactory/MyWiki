var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { Inject, Injectable } from '@nestjs/common';
import { events as eventsTable, jobs as jobsTable, } from '@libro/db';
import { EVENT_CATALOG, isEventType, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
/** 04 §10.4 · 05 §5 워크스페이스 이벤트 채널 */
export const eventChannel = (ws) => `libro:ev:${ws}`;
export const EVENT_CHANNEL_PATTERN = 'libro:ev:*';
/** worker를 깨우는 Redis 리스트 (값은 의미 없음, 작업은 DB jobs에 있다) */
export const JOBS_WAKE_KEY = 'libro:jobs:wake';
/** 트랜잭션 안에서 이벤트·작업을 모은다. 커밋되면 함께 남고 롤백되면 함께 사라진다 */
export class EventBuffer {
    pending = [];
    jobs = [];
    emit(ws, type, audience, data) {
        if (!isEventType(type))
            throw new Error(`등록되지 않은 이벤트: ${String(type)}`);
        const entry = EVENT_CATALOG[type];
        if (entry.audience !== audience.kind)
            throw new Error(`${type}의 받는 사람은 ${entry.audience}입니다 (받은 값 ${audience.kind})`);
        const parsed = entry.data.parse(data);
        const pageIds = audience.kind === 'pages' || audience.kind === 'subscribers' ? audience.pageIds : [];
        const userIds = audience.kind === 'users'
            ? audience.userIds
            : audience.kind === 'teamspace'
                ? (audience.userIds ?? [])
                : [];
        if (audience.kind === 'teamspace' &&
            parsed.teamspaceId !== audience.teamspaceId)
            throw new Error('teamspace 이벤트의 data.teamspaceId가 받는 사람과 다릅니다');
        this.pending.push({ ws, type, pageIds, userIds, data: parsed });
    }
    job(ws, type, payload, opts = {}) {
        this.jobs.push({ ws, type, payload, ...opts });
    }
}
/**
 * 04 §10.4 발행 파이프라인: 도메인 쓰기 → (마지막에) 카운터 증가 + events INSERT → COMMIT → PUBLISH libro:ev:{ws}.
 * PUBLISH가 실패해도 이벤트는 DB에 있다. Gateway가 seq 구멍을 보면 DB에서 메운다.
 */
let Publisher = class Publisher {
    db;
    redis;
    constructor(db, conn) {
        this.db = db;
        this.redis = conn.redis;
    }
    async run(fn) {
        const buffer = new EventBuffer();
        const { result, recorded } = await this.db.transaction(async (tx) => {
            const result = await fn(tx, buffer);
            if (buffer.jobs.length)
                await tx
                    .insert(jobsTable)
                    .values(buffer.jobs.map((j) => ({
                    workspaceId: j.ws,
                    type: j.type,
                    payload: j.payload,
                    ...(j.runAt ? { runAt: j.runAt } : {}),
                    ...(j.dedupeKey ? { dedupeKey: j.dedupeKey } : {}),
                })))
                    .onConflictDoNothing();
            const recorded = await this.record(tx, buffer.pending);
            return { result, recorded };
        });
        await this.publish(recorded);
        if (buffer.jobs.length)
            await this.wakeWorker();
        return { result, events: recorded };
    }
    /** 워크스페이스별로 카운터를 한 번만 올린다. 커밋 순서 = seq 순서 (카운터 행 잠금) */
    async record(tx, pending) {
        if (!pending.length)
            return [];
        const byWs = new Map();
        for (const e of pending)
            byWs.set(e.ws, [...(byWs.get(e.ws) ?? []), e]);
        const out = [];
        const at = new Date();
        for (const [ws, list] of [...byWs].sort(([a], [b]) => a.localeCompare(b))) {
            const { rows } = await tx.execute(sql `
        UPDATE workspace_event_counters SET seq = seq + ${list.length} WHERE workspace_id = ${ws} RETURNING seq`);
            if (!rows[0])
                throw new Error(`workspace_event_counters 행이 없습니다: ${ws}`);
            const first = Number(rows[0].seq) - list.length + 1;
            list.forEach((e, i) => out.push({
                ws,
                seq: first + i,
                type: e.type,
                pageIds: e.pageIds,
                userIds: e.userIds,
                data: e.data,
                at: at.toISOString(),
            }));
        }
        await tx.insert(eventsTable).values(out.map((e) => ({
            workspaceId: e.ws,
            seq: e.seq,
            type: e.type,
            pageIds: e.pageIds,
            userIds: e.userIds,
            data: e.data,
            createdAt: at,
        })));
        return out;
    }
    /** 커밋 후 발행 */
    async publish(recorded) {
        if (!recorded.length)
            return;
        try {
            const pipe = this.redis.pipeline();
            for (const e of recorded)
                pipe.publish(eventChannel(e.ws), JSON.stringify(e));
            await pipe.exec();
        }
        catch {
            /* Gateway가 seq 구멍·주기 확인으로 DB에서 메운다 */
        }
    }
    async wakeWorker() {
        try {
            await this.redis.multi().lpush(JOBS_WAKE_KEY, '1').ltrim(JOBS_WAKE_KEY, 0, 99).exec();
        }
        catch {
            /* worker는 주기적으로 jobs를 확인한다 */
        }
    }
};
Publisher = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, Object])
], Publisher);
export { Publisher };
//# sourceMappingURL=publisher.js.map