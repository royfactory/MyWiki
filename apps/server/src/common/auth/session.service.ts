import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sessions, type Database, type SessionRevokeReason } from '@libro/db';
import { TIMINGS } from '@libro/shared';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { CONNECTIONS, DB } from '../infra/tokens.js';
import type { Connections } from '../infra/connections.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const hashEquals = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** 폐기 표시는 Access 토큰 수명 동안만 있으면 된다 (그 뒤 토큰은 어차피 만료) */
const REVOKED_TTL_SEC = Math.ceil(TIMINGS.accessTokenTtlMs / 1000) + 60;

/** 사용자 신호 채널 (기록하지 않는 개인 신호: session.revoked). Gateway·collab이 구독한다 */
export const userSignalChannel = (userId: string) => `libro:user:${userId}`;
export const revokedKey = (sessionId: string) => `revoked:${sessionId}`;

export interface SessionMeta {
  device?: string | undefined;
  ip?: string | undefined;
}

/**
 * 세션과 Refresh rotation (AUTH-03, 04 §8.1).
 * Refresh 토큰 = "{sessionId}.{무작위}". 세션 행에는 현재 토큰 해시만 둔다. 쓸 때마다 새 토큰으로 바꾼다.
 * 이미 바뀐 토큰이 다시 오면(재사용) 그 계열(family_id) 전체를 폐기한다.
 * 단 직전 토큰은 교체 후 30초까지 받아 준다(여러 탭이 동시에 갱신).
 */
@Injectable()
export class SessionService {
  private readonly redis: Redis;
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) conn: Connections,
  ) {
    this.redis = conn.redis;
  }

  async create(
    userId: string,
    meta: SessionMeta,
  ): Promise<{ sessionId: string; refreshToken: string }> {
    const sessionId = uuidv7();
    const refreshToken = `${sessionId}.${randomBytes(32).toString('base64url')}`;
    await this.db.insert(sessions).values({
      id: sessionId,
      userId,
      familyId: sessionId,
      refreshHash: sha256(refreshToken),
      device: summarizeDevice(meta.device),
      ip: meta.ip ?? null,
      expiresAt: new Date(Date.now() + TIMINGS.refreshTokenTtlMs),
    });
    return { sessionId, refreshToken };
  }

  /** 성공 → 새 토큰(유예 안의 직전 토큰이면 refreshToken=null: 쿠키는 그대로). 실패 → null */
  async rotate(
    refreshToken: string,
    meta: SessionMeta,
  ): Promise<{ userId: string; sessionId: string; refreshToken: string | null } | null> {
    const sessionId = refreshToken.split('.')[0] ?? '';
    if (!/^[0-9a-f-]{36}$/.test(sessionId)) return null;
    const presented = sha256(refreshToken);
    const load = async () => {
      const [s] = await this.db.select().from(sessions).where(eq(sessions.id, sessionId));
      return s && !s.revokedAt && s.expiresAt >= new Date() ? s : undefined;
    };
    const s = await load();
    if (!s) return null;
    if (hashEquals(presented, s.refreshHash)) {
      const next = `${sessionId}.${randomBytes(32).toString('base64url')}`;
      const now = new Date();
      const updated = await this.db
        .update(sessions)
        .set({
          refreshHash: sha256(next),
          prevRefreshHash: s.refreshHash,
          rotatedAt: now,
          lastSeenAt: now,
          ip: meta.ip ?? s.ip,
        })
        .where(
          and(
            eq(sessions.id, s.id),
            eq(sessions.refreshHash, s.refreshHash),
            isNull(sessions.revokedAt),
          ),
        )
        .returning({ id: sessions.id });
      if (updated.length === 1) return { userId: s.userId, sessionId: s.id, refreshToken: next };
      const fresh = await load();
      if (fresh && this.withinGrace(fresh, presented))
        return { userId: fresh.userId, sessionId: fresh.id, refreshToken: null };
      return null;
    }
    if (this.withinGrace(s, presented))
      return { userId: s.userId, sessionId: s.id, refreshToken: null };
    // AUTH-03 재사용 감지: 계열 전체 만료
    await this.revokeFamily(s.familyId, s.userId, 'reuse_detected');
    return null;
  }

  private withinGrace(
    s: { prevRefreshHash: string | null; rotatedAt: Date | null },
    presented: string,
  ) {
    return (
      !!s.prevRefreshHash &&
      !!s.rotatedAt &&
      Date.now() - s.rotatedAt.getTime() <= TIMINGS.refreshReuseGraceMs &&
      hashEquals(presented, s.prevRefreshHash)
    );
  }

  async revoke(sessionId: string, userId: string, reason: SessionRevokeReason): Promise<boolean> {
    const r = await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)),
      )
      .returning({ id: sessions.id });
    await this.signalRevoked(userId, [sessionId]);
    return r.length > 0;
  }

  async revokeFamily(
    familyId: string,
    userId: string,
    reason: SessionRevokeReason,
  ): Promise<number> {
    const r = await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    await this.signalRevoked(userId, [familyId, ...r.map((x) => x.id)]);
    return r.length;
  }

  /**
   * 사용자의 모든 세션 폐기 (ADM-01 비활성화). 계열마다 revokeFamily → Redis 폐기 표시 + 신호 →
   * Gateway(4001)·collab 연결이 즉시 끊긴다. 폐기한 세션 수
   */
  async revokeAllForUser(userId: string, reason: SessionRevokeReason): Promise<number> {
    const rows = await this.db
      .selectDistinct({ familyId: sessions.familyId })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    let n = 0;
    for (const r of rows) n += await this.revokeFamily(r.familyId, userId, reason);
    return n;
  }

  /** 현재 기기를 뺀 모든 세션 폐기 (AUTH-03 전체 로그아웃) */
  async revokeOthers(userId: string, keepSessionId: string): Promise<number> {
    const r = await this.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: 'logout_all' })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          ne(sessions.id, keepSessionId),
        ),
      )
      .returning({ id: sessions.id });
    await this.signalRevoked(
      userId,
      r.map((x) => x.id),
    );
    return r.length;
  }

  /** 폐기 표시(Redis) + 실시간·공동 편집 연결 즉시 끊기 신호 (AUTH-03) */
  private async signalRevoked(userId: string, sessionIds: string[]) {
    const ids = [...new Set(sessionIds)];
    if (ids.length === 0) return;
    const multi = this.redis.multi();
    for (const id of ids) multi.set(revokedKey(id), '1', 'EX', REVOKED_TTL_SEC);
    for (const id of ids)
      multi.publish(
        userSignalChannel(userId),
        JSON.stringify({ type: 'session.revoked', sessionId: id }),
      );
    await multi.exec();
  }

  /** Redis 표시를 먼저 보고, 없으면 DB를 본다 (Redis가 비워져도 폐기된 세션을 통과시키지 않게) */
  async isActive(sessionId: string): Promise<boolean> {
    if ((await this.redis.exists(revokedKey(sessionId))) === 1) return false;
    const [s] = await this.db
      .select({ revokedAt: sessions.revokedAt, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return !!s && !s.revokedAt && s.expiresAt >= new Date();
  }

  async list(userId: string) {
    return this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .orderBy(desc(sessions.lastSeenAt));
  }
}

/** User-Agent 요약 (기기 목록 표시용, 120자) */
export function summarizeDevice(ua: string | undefined): string | null {
  if (!ua) return null;
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  const app = /Electron\//.test(ua)
    ? '세아리브로 앱'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  return (app && os ? `${app} · ${os}` : (app ?? os ?? ua)).slice(0, 120);
}
