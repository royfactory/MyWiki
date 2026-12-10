import type { PageRole } from '@libro/shared';
import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { Database } from '@libro/db';
import {
  ClientFrame,
  EPHEMERAL_TYPES,
  EVENT_CATALOG,
  isEventType,
  LIMITS,
  RT_CLOSE,
  TIMINGS,
  type ServerFrame,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import type { Logger } from '../../common/infra/logger.js';
import { stripBasePath } from '../../common/infra/base-path.js';
import {
  gatewayConnectionsOpened,
  gatewayDeliveryDuration,
  gatewayReplayed,
  gatewayResyncs,
  gatewayUpgradesRejected,
} from '../../common/metrics/metrics.js';
import { consumeTicket } from '../../common/auth/tickets.js';
import { revokedKey } from '../../common/auth/session.service.js';
import { type PermissionService, uuidArray } from '../../common/permission/permission.service.js';

/** 서버 전용 필드(`_`로 시작)는 클라이언트에 보내지 않는다 */
export function publicData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  return Object.fromEntries(
    Object.entries(data as Record<string, unknown>).filter(([k]) => !k.startsWith('_')),
  );
}
import { EVENT_CHANNEL_PATTERN, type WireEvent } from '../publisher/publisher.js';

// 04 §10 이벤트 WebSocket: WSS {base}rt?ticket=…&cursor=<seq>
// - 티켓(60초 1회용, GETDEL) → 커서 이후 재전송(1만 건·48시간 초과면 resync_required) → 실시간
// - 받는 사람 권한으로 거른다(RT-04), seq 순서·중복 없이 (구멍은 DB에서 메운다)
// - 30초 heartbeat, 2회 놓치면 끊음 (RT-06), 세션 폐기 즉시 4001 (AUTH-03)

const ephChannel = (ws: string) => `libro:eph:${ws}`;
const USER_SIGNAL_PATTERN = 'libro:user:*';

interface Conn {
  id: string;
  ws: WebSocket;
  userId: string;
  sessionId: string;
  workspaceId: string;
  /** 이 연결에 마지막으로 보낸(또는 건너뛴) seq */
  cursor: number;
  subs: Set<string>;
  /** 재전송 중이면 실시간 이벤트를 쌓아 둔다 */
  replaying: boolean;
  queue: WireEvent[];
  missed: number;
  /** 프레임 처리 직렬화 (재전송·구멍 메우기·전달 순서 보장) */
  chain: Promise<void>;
  ephTimes: number[];
  /** eph에 싣는 표시 이름 (서버가 정한다, 처음 쓸 때 읽음) */
  displayName?: Promise<string>;
}

export interface GatewayOptions {
  db: Database;
  redis: Redis;
  /** subscribe 전용 연결 */
  subscriber: Redis;
  perms: PermissionService;
  logger: Logger;
  allowedOrigins: string[];
  /** Origin 없는 연결 거절 (운영). 개발은 도구 연결 허용 + 루프백 origin 허용 */
  production: boolean;
  basePrefixes: string[];
  heartbeatMs?: number;
  catchUpMs?: number;
}

export class Gateway {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private readonly conns = new Set<Conn>();
  private timers: NodeJS.Timeout[] = [];
  private closing = false;
  readonly heartbeatMs: number;

  constructor(private readonly o: GatewayOptions) {
    this.heartbeatMs = o.heartbeatMs ?? TIMINGS.heartbeatIntervalMs;
  }

  get connectionCount() {
    return this.conns.size;
  }

  async attach(server: Server): Promise<void> {
    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket as Socket, head).catch((err) => {
        this.o.logger.error({ err }, 'rt upgrade failed');
        if (!socket.destroyed) {
          socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
          socket.destroy();
        }
      });
    });
    this.o.subscriber.on('pmessage', (_p, channel, raw) => {
      try {
        this.onRedis(channel, raw);
      } catch (err) {
        this.o.logger.warn({ err, channel }, 'bad redis message');
      }
    });
    await this.o.subscriber.psubscribe(EVENT_CHANNEL_PATTERN, USER_SIGNAL_PATTERN, 'libro:eph:*');
    this.timers.push(setInterval(() => this.beat(), this.heartbeatMs));
    this.timers.push(setInterval(() => void this.catchUpAll(), this.o.catchUpMs ?? 5_000));
    this.timers.push(setInterval(() => void this.checkSessions(), 60_000));
  }

  async close(): Promise<void> {
    this.closing = true;
    this.timers.forEach(clearInterval);
    for (const c of this.conns) c.ws.close(RT_CLOSE.serviceRestart, 'restart');
    await new Promise((r) => setTimeout(r, 200));
    for (const c of this.conns) c.ws.terminate();
    await this.o.subscriber.punsubscribe().catch(() => {});
  }

  // ── 연결 ─────────────────────────────────────────────
  private async handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer) {
    const reject = (status: number, text: string) => {
      gatewayUpgradesRejected.inc({ status });
      socket.write(`HTTP/1.1 ${status} ${text}\r\n\r\n`);
      socket.destroy();
    };
    if (this.closing) return reject(503, 'Service Unavailable');
    const url = new URL(req.url ?? '/', 'http://x');
    if (stripBasePath(url.pathname, this.o.basePrefixes).path !== '/rt')
      return reject(404, 'Not Found');
    const origin = req.headers.origin;
    const originOk = origin
      ? this.o.allowedOrigins.includes(origin) ||
        (!this.o.production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
      : !this.o.production;
    if (!originOk) return reject(403, 'Forbidden');
    const t = await consumeTicket(this.o.redis, 'rt', url.searchParams.get('ticket'));
    if (!t) return reject(401, 'Unauthorized');
    if ((await this.o.redis.exists(revokedKey(t.sessionId))) === 1)
      return reject(401, 'Unauthorized');
    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor !== null && /^\d{1,15}$/.test(rawCursor) ? Number(rawCursor) : null;
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const conn: Conn = {
        id: randomUUID(),
        ws,
        userId: t.userId,
        sessionId: t.sessionId,
        workspaceId: t.workspaceId,
        cursor: 0,
        subs: new Set(),
        replaying: true,
        queue: [],
        missed: 0,
        chain: Promise.resolve(),
        ephTimes: [],
      };
      this.conns.add(conn);
      gatewayConnectionsOpened.inc();
      ws.on('message', (data) => this.onFrame(conn, data.toString()));
      ws.on('pong', () => (conn.missed = 0));
      ws.on('close', () => this.conns.delete(conn));
      ws.on('error', () => ws.terminate());
      this.send(conn, {
        t: 'hello',
        connectionId: conn.id,
        ws: conn.workspaceId,
        heartbeatMs: this.heartbeatMs,
      });
      this.enqueue(conn, () => this.start(conn, cursor));
    });
  }

  private enqueue(conn: Conn, fn: () => Promise<void>) {
    conn.chain = conn.chain.then(fn).catch((err) => {
      this.o.logger.error({ err }, 'rt connection task failed');
      conn.ws.close(1011, 'internal error');
    });
  }

  /** RT-03 커서 이후 재전송 */
  private async start(conn: Conn, cursor: number | null) {
    const upTo = await this.currentSeq(conn.workspaceId);
    if (cursor === null || cursor === upTo) conn.cursor = upTo;
    else if (cursor > upTo || upTo - cursor > LIMITS.replayMax) return this.resync(conn, upTo);
    else {
      conn.cursor = cursor;
      const ok = await this.fill(conn, upTo, true, 'cursor');
      if (!ok) return this.resync(conn, upTo);
    }
    conn.replaying = false;
    const queued = conn.queue.splice(0);
    for (const e of queued) await this.handleLive(conn, e);
    this.send(conn, { t: 'ready', seq: conn.cursor });
  }

  private resync(conn: Conn, upTo: number) {
    gatewayResyncs.inc();
    conn.cursor = upTo;
    conn.replaying = false;
    conn.queue = conn.queue.filter((e) => e.seq > upTo);
    this.send(conn, { t: 'resync_required', seq: upTo });
    this.send(conn, { t: 'ready', seq: upTo });
  }

  private async currentSeq(ws: string): Promise<number> {
    const { rows } = await this.o.db.execute<{ seq: string }>(
      sql`SELECT seq FROM workspace_event_counters WHERE workspace_id = ${ws}`,
    );
    return Number(rows[0]?.seq ?? 0);
  }

  /**
   * (conn.cursor, upTo] 이벤트를 DB에서 읽어 보낸다. checkRetention이면 첫 이벤트가 cursor+1이 아닐 때(48시간 보관이
   * 지나 앞이 지워짐) false
   */
  private async fill(
    conn: Conn,
    upTo: number,
    checkRetention: boolean,
    reason: 'cursor' | 'gap' | 'catchup',
  ): Promise<boolean> {
    let first = true;
    // QA B12: 이 재전송 동안 판정 캐시 (구독은 바뀔 수 있으니 페이지 역할만 담는다)
    const cache = newAdmitCache();
    while (conn.cursor < upTo) {
      const { rows } = await this.o.db.execute<{
        seq: string;
        type: string;
        page_ids: string[];
        user_ids: string[];
        data: unknown;
        created_at: Date;
      }>(sql`
        SELECT seq, type, page_ids, user_ids, data, created_at FROM events
         WHERE workspace_id = ${conn.workspaceId} AND seq > ${conn.cursor} AND seq <= ${upTo}
         ORDER BY seq LIMIT ${LIMITS.replayPage}`);
      if (
        first &&
        checkRetention &&
        (rows.length === 0 || Number(rows[0]!.seq) !== conn.cursor + 1)
      )
        return false;
      first = false;
      if (rows.length === 0) {
        // 커밋 전 seq(롤백된 트랜잭션은 없다: 카운터도 같이 롤백) — 아직 보이지 않으면 다음에 다시
        return true;
      }
      const current = await this.currentComments(conn.workspaceId, rows);
      // QA2 B12: 이 묶음(최대 replayPage건)의 페이지 역할을 한 번에 판정해 캐시에 넣는다 (건마다 쿼리하지 않는다)
      const unseen = [...new Set(rows.flatMap((r) => r.page_ids ?? []))].filter(
        (id) => !cache.roles.has(id),
      );
      if (unseen.length) {
        const roles = await this.o.perms.pageRoles(conn, unseen, cache.memo);
        for (const [id, role] of roles) cache.roles.set(id, !!role);
      }
      for (const r of rows) {
        patchComments(r.data, current);
        await this.deliver(
          conn,
          {
            ws: conn.workspaceId,
            seq: Number(r.seq),
            type: r.type,
            pageIds: r.page_ids,
            userIds: r.user_ids,
            data: r.data,
            at: new Date(r.created_at).toISOString(),
          },
          cache,
          reason,
        );
      }
    }
    return true;
  }

  /** M2 보안 확인: 재전송하는 댓글 이벤트의 본문을 지금 상태로 (지워진 댓글 본문이 다시 나가지 않게) */
  private async currentComments(ws: string, rows: Array<{ type: string; data: unknown }>) {
    const ids = new Set<string>();
    for (const r of rows) for (const c of commentsIn(r.data)) ids.add(c.id);
    if (!ids.size) return new Map<string, CommentNow>();
    const { rows: cur } = await this.o.db.execute<{
      id: string;
      body: unknown;
      body_text: string;
      edited_at: Date | string | null;
      deleted_at: Date | string | null;
    }>(sql`SELECT id, body, body_text, edited_at, deleted_at FROM comments
            WHERE workspace_id = ${ws} AND id = ANY(${uuidArray([...ids])})`);
    return new Map(
      cur.map((c) => [
        c.id,
        {
          body: c.deleted_at ? null : c.body,
          bodyText: c.deleted_at ? '' : c.body_text,
          editedAt: c.edited_at ? new Date(c.edited_at).toISOString() : null,
          deletedAt: c.deleted_at ? new Date(c.deleted_at).toISOString() : null,
        },
      ]),
    );
  }

  // ── 실시간 ───────────────────────────────────────────
  private onRedis(channel: string, raw: string) {
    if (channel.startsWith('libro:ev:')) {
      const e = JSON.parse(raw) as WireEvent;
      for (const c of this.conns) {
        if (c.workspaceId !== e.ws) continue;
        if (c.replaying) c.queue.push(e);
        else this.enqueue(c, () => this.handleLive(c, e));
      }
    } else if (channel.startsWith('libro:user:')) {
      const msg = JSON.parse(raw) as { type?: string; sessionId?: string };
      if (msg.type === 'session.revoked')
        for (const c of this.conns)
          if (c.sessionId === msg.sessionId) c.ws.close(RT_CLOSE.sessionRevoked, 'session revoked');
    } else if (channel.startsWith('libro:eph:')) {
      const msg = JSON.parse(raw) as {
        ws: string;
        from: string;
        type: string;
        data: { dbId?: string };
      };
      for (const c of this.conns) {
        if (
          c.workspaceId !== msg.ws ||
          c.id === msg.from ||
          !msg.data.dbId ||
          !c.subs.has(msg.data.dbId)
        )
          continue;
        this.enqueue(c, async () => {
          if (await this.o.perms.pageRole(c, msg.data.dbId!))
            this.send(c, { t: 'eph', type: msg.type, data: msg.data });
        });
      }
    }
  }

  private async handleLive(conn: Conn, e: WireEvent) {
    if (e.seq <= conn.cursor) return; // 이미 보냄 (재전송과 겹침)
    if (e.seq > conn.cursor + 1) await this.fill(conn, e.seq - 1, false, 'gap'); // 구멍
    if (e.seq === conn.cursor + 1) await this.deliver(conn, e);
  }

  /** 주기적으로 카운터와 맞춰 본다 (마지막 PUBLISH가 사라진 경우) */
  private async catchUpAll() {
    const byWs = new Map<string, Conn[]>();
    for (const c of this.conns)
      if (!c.replaying) byWs.set(c.workspaceId, [...(byWs.get(c.workspaceId) ?? []), c]);
    for (const [ws, list] of byWs) {
      const upTo = await this.currentSeq(ws).catch(() => 0);
      for (const c of list)
        if (c.cursor < upTo)
          this.enqueue(c, async () => void (await this.fill(c, upTo, false, 'catchup')));
    }
  }

  /** 받는 사람 필터 (04 §10.3 audience) 후 전송. 보내지 않아도 cursor는 넘긴다 */
  private async deliver(
    conn: Conn,
    e: WireEvent,
    cache?: AdmitCache,
    replay?: 'cursor' | 'gap' | 'catchup',
  ) {
    conn.cursor = Math.max(conn.cursor, e.seq);
    if (await this.admit(conn, e, cache)) {
      this.send(conn, {
        t: 'ev',
        seq: e.seq,
        type: e.type,
        ws: e.ws,
        at: e.at,
        data: publicData(e.data),
      });
      // 09 §4.2 실시간 전달 지연 / DB에서 다시 보낸 수
      if (replay) gatewayReplayed.inc({ reason: replay });
      else {
        const sent = (Date.now() - Date.parse(e.at)) / 1000;
        if (sent >= 0) gatewayDeliveryDuration.observe(undefined, sent);
      }
    }
  }

  /**
   * cache: QA B12 재전송 묶음 동안 같은 페이지·사용자 판정을 한 번만 (같은 시점의 현재 권한이라 결과가 같다)
   */
  async admit(
    conn: Pick<Conn, 'userId' | 'workspaceId' | 'subs'>,
    e: WireEvent,
    cache?: AdmitCache,
  ): Promise<boolean> {
    if (!isEventType(e.type)) return false;
    const audience = EVENT_CATALOG[e.type].audience;
    const c = cache ?? newAdmitCache();
    const role = async (id: string) => {
      if (!c.roles.has(id)) c.roles.set(id, !!(await this.o.perms.pageRole(conn, id, c.memo)));
      return c.roles.get(id)!;
    };
    const anyVisible = async (ids: string[]) => {
      for (const id of ids) if (await role(id)) return true;
      return false;
    };
    // 비활성 사용자에게는 본인 전용·팀스페이스 이벤트도 보내지 않는다 (pages 계열은 can()이 이미 거른다)
    const active = async () => {
      if (c.active === undefined) c.active = await this.o.perms.userActive(conn);
      return c.active;
    };
    switch (audience) {
      case 'users':
        return e.userIds.includes(conn.userId) && (await active());
      case 'pages':
        // H1: 이동 후 못 보게 된 사람 중 이전 위치에서는 보이던 사람만 (제목 없는 신호)
        if (e.type === 'page.removed_from_tree') {
          const d = e.data as {
            pageId: string;
            _from?: Parameters<PermissionService['roleAt']>[1];
          };
          if (!d._from || (await this.o.perms.pageRole(conn, d.pageId))) return false;
          return !!(await this.o.perms.roleAt(conn, d._from));
        }
        // VER-04 영구 삭제된 페이지: 지우기 전 full 보유자만 (서버가 _userIds에 담는다)
        if (e.type === 'page.purged') {
          const u = (e.data as { _userIds?: string[] })._userIds ?? [];
          return u.includes(conn.userId) && (await active());
        }
        // 휴지통으로 간 페이지는 이미 안 보이므로 휴지통과 무관한 역할로 본다 (볼 수 있던 사람)
        if (e.type === 'page.trashed') {
          for (const id of e.pageIds) {
            const k = `trash:${id}`;
            if (!c.roles.has(k)) c.roles.set(k, !!(await this.o.perms.roleIgnoringTrash(conn, id)));
            if (c.roles.get(k)) return true;
          }
          return false;
        }
        return anyVisible(e.pageIds);
      case 'subscribers':
        return anyVisible(e.pageIds.filter((id) => conn.subs.has(id)));
      case 'teamspace': {
        if (!(await active())) return false;
        if (e.userIds.includes(conn.userId)) return true;
        const tsId = (e.data as { teamspaceId?: string }).teamspaceId;
        if (!tsId) return false;
        const k = `ts:${tsId}`;
        if (!c.roles.has(k)) {
          const { rows } = await this.o.db.execute<{ ok: boolean }>(sql`
            SELECT (t.visibility = 'open' OR t.id = ANY(${uuidArray(Object.keys((await this.o.perms.subjects(conn)).teamspaces))})) AS ok
              FROM teamspaces t WHERE t.id = ${tsId} AND t.workspace_id = ${conn.workspaceId} AND t.deleted_at IS NULL`);
          c.roles.set(k, rows[0]?.ok === true);
        }
        return c.roles.get(k)!;
      }
    }
  }

  // ── 클라이언트 프레임 ────────────────────────────────
  private onFrame(conn: Conn, raw: string) {
    conn.missed = 0;
    let parsed: ClientFrame;
    try {
      parsed = ClientFrame.parse(JSON.parse(raw));
    } catch {
      return this.send(conn, { t: 'error', code: 'BAD_FRAME', message: '알 수 없는 프레임입니다' });
    }
    switch (parsed.t) {
      case 'sub':
        conn.subs = new Set(parsed.pages.map((p) => p.toLowerCase()));
        return;
      case 'ping':
      case 'pong':
      case 'ack':
        return;
      case 'eph': {
        if (!(EPHEMERAL_TYPES as readonly string[]).includes(parsed.type)) return;
        const now = Date.now();
        conn.ephTimes = conn.ephTimes.filter((t) => now - t < 5_000);
        if (conn.ephTimes.length >= 20) return;
        conn.ephTimes.push(now);
        // M4 웹: 보내는 사람이 정한 값은 dbId·rowId·propertyId만 받고 userId·name은 연결 사용자 값으로 덮어쓴다
        const raw = (parsed.data ?? {}) as Record<string, unknown>;
        const uuidOrNull = (v: unknown) =>
          typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v.toLowerCase() : null;
        const dbId = uuidOrNull(raw.dbId);
        if (!dbId) return;
        const rowId = uuidOrNull(raw.rowId);
        const propertyId = uuidOrNull(raw.propertyId);
        conn.displayName ??= this.o.db
          .execute<{ name: string }>(sql`SELECT name FROM users WHERE id = ${conn.userId}`)
          .then((r) => r.rows[0]?.name ?? '')
          .catch(() => '');
        // L5 보내는 사람도 그 DB를 볼 수 있어야 한다 (편집 프레즌스는 edit 이상만 의미 있지만 view로 충분히 숨긴다)
        this.enqueue(conn, async () => {
          if (!(await this.o.perms.pageRole(conn, dbId))) return;
          await this.o.redis
            .publish(
              ephChannel(conn.workspaceId),
              JSON.stringify({
                ws: conn.workspaceId,
                from: conn.id,
                type: parsed.type,
                data: {
                  dbId,
                  rowId: rowId && propertyId ? rowId : null,
                  propertyId: rowId && propertyId ? propertyId : null,
                  userId: conn.userId,
                  name: await conn.displayName!,
                },
              }),
            )
            .catch(() => {});
        });
        return;
      }
    }
  }

  private beat() {
    for (const c of this.conns) {
      if (c.missed >= TIMINGS.heartbeatMissLimit) {
        c.ws.close(RT_CLOSE.heartbeatTimeout, 'heartbeat timeout');
        setTimeout(() => c.ws.terminate(), 1_000).unref();
        continue;
      }
      c.missed++;
      this.send(c, { t: 'ping' });
    }
  }

  /** 만료된 세션 연결 정리 (폐기는 신호로 즉시, 만료는 여기서) */
  private async checkSessions() {
    const ids = [...new Set([...this.conns].map((c) => c.sessionId))];
    if (!ids.length) return;
    const { rows } = await this.o.db.execute<{ id: string }>(sql`
      SELECT id FROM sessions WHERE id = ANY(${uuidArray(ids)}) AND revoked_at IS NULL AND expires_at > now()`);
    const alive = new Set(rows.map((r) => r.id));
    for (const c of this.conns)
      if (!alive.has(c.sessionId)) c.ws.close(RT_CLOSE.sessionRevoked, 'session expired');
  }

  private send(conn: Conn, frame: ServerFrame) {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(frame));
  }
}

type CommentNow = {
  body: unknown;
  bodyText: string;
  editedAt: string | null;
  deletedAt: string | null;
};
type CommentLike = { id: string } & Partial<CommentNow>;

function commentsIn(data: unknown): CommentLike[] {
  const d = data as { comment?: CommentLike; thread?: { comments?: CommentLike[] } } | null;
  const out: CommentLike[] = [];
  if (d?.comment?.id) out.push(d.comment);
  for (const c of d?.thread?.comments ?? []) if (c?.id) out.push(c);
  return out;
}

/** 이벤트 data 안 댓글을 지금 상태로 바꾼다 (없어진 댓글은 지운 것으로) */
function patchComments(data: unknown, current: Map<string, CommentNow>) {
  for (const c of commentsIn(data)) {
    const now = current.get(c.id) ?? {
      body: null,
      bodyText: '',
      editedAt: c.editedAt ?? null,
      deletedAt: c.deletedAt ?? new Date(0).toISOString(),
    };
    Object.assign(c, now);
  }
}

/** QA B12 재전송 판정 캐시: 페이지 ID → 볼 수 있음, 활성 여부, 권한 사실 memo */
export type AdmitCache = {
  roles: Map<string, boolean>;
  active?: boolean;
  memo: Map<string, PageRole | null>;
};
export const newAdmitCache = (): AdmitCache => ({ roles: new Map(), memo: new Map() });
