import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  AUDIT_EXPORT_MAX,
  AuditLogExportQuery,
  AuditLogListResponse,
  AuditLogQuery,
  type AuditLogDto,
  type UserRef,
} from '@libro/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { limitWrite } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from '../users/user-refs.js';
import { decodeCursor, encodeCursor, likeEscape } from './cursor.js';

type Row = {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  data: Record<string, unknown>;
  ip: string | null;
  created_at: Date | string;
  micros: string;
};

/** CSV 셀: 수식 주입 방지(=, +, -, @, 탭, CR로 시작하면 ' 붙임) + 따옴표 이스케이프 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** ADM-04 감사 로그 조회·CSV (수정·삭제 경로 없음, DB 트리거가 UPDATE를 막는다) */
@Controller('admin/audit-logs')
export class AuditLogsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  private where(a: Actor, q: z.output<typeof AuditLogExportQuery>): SQL[] {
    const c: SQL[] = [sql`l.workspace_id = ${a.workspaceId}`];
    if (q.from) c.push(sql`l.created_at >= ${q.from}::timestamptz`);
    if (q.to) c.push(sql`l.created_at < ${q.to}::timestamptz`);
    if (q.actorId) c.push(sql`l.actor_id = ${q.actorId}`);
    if (q.action)
      c.push(
        q.action.endsWith('.')
          ? sql`l.action LIKE ${`${likeEscape(q.action)}%`}`
          : sql`l.action = ${q.action}`,
      );
    return c;
  }

  private async rows(conds: SQL[], limit: number): Promise<Row[]> {
    // tenant-scope: 조건(conds)은 where()가 만들고 첫 조건이 항상 l.workspace_id = 내 워크스페이스
    const { rows } = await this.db.execute<Row>(sql`
      SELECT l.id, l.actor_id, u.name AS actor_name, u.email AS actor_email, l.action, l.target_type, l.target_id,
             l.data, host(l.ip) AS ip, l.created_at,
             (extract(epoch FROM l.created_at) * 1000000)::bigint::text AS micros
        FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
       WHERE ${sql.join(conds, sql` AND `)}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit}`);
    return rows;
  }

  @Perm('workspace.manage')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(AuditLogQuery)) q: z.output<typeof AuditLogQuery>,
  ): Promise<AuditLogListResponse> {
    const conds = this.where(a, q);
    const cur = decodeCursor(q.cursor, 2);
    if (cur) {
      if (!/^\d+$/.test(cur[0]!))
        throw new DomainError('VALIDATION_FAILED', '커서가 올바르지 않습니다');
      conds.push(
        sql`((extract(epoch FROM l.created_at) * 1000000)::bigint, l.id) < (${cur[0]}::bigint, ${cur[1]}::uuid)`,
      );
    }
    const rows = await this.rows(conds, q.limit + 1);
    const page = rows.slice(0, q.limit);
    const refs = await this.users.load(
      a.workspaceId,
      page.map((r) => r.actor_id),
    );
    const items: AuditLogDto[] = page.map((r) => ({
      id: r.id,
      action: r.action,
      actor: r.actor_id
        ? (refs.get(r.actor_id) ??
          ({ id: r.actor_id, name: r.actor_name ?? '', avatarUrl: null } satisfies UserRef))
        : null,
      targetType: r.target_type,
      targetId: r.target_id,
      data: r.data ?? {},
      ip: r.ip,
      createdAt: iso(r.created_at),
    }));
    const last = page.at(-1);
    return respond(AuditLogListResponse, {
      items,
      nextCursor: rows.length > q.limit && last ? encodeCursor([last.micros, last.id]) : null,
    });
  }

  /** CSV (UTF-8 BOM, 최신순, 최대 AUDIT_EXPORT_MAX행). 내보내기 자체는 기록하지 않는다(조회) */
  @Perm('workspace.manage')
  @Get('export')
  async export(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(AuditLogExportQuery)) q: z.output<typeof AuditLogExportQuery>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await limitWrite(this.conn.redis, 'audit-export', a.userId);
    const rows = await this.rows(this.where(a, q), AUDIT_EXPORT_MAX);
    const header = [
      '시각(UTC)',
      '행위자',
      '행위자 이메일',
      '종류',
      '대상 종류',
      '대상 ID',
      'IP',
      '내용',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      const { requestId: _rid, ...data } = r.data ?? {};
      lines.push(
        [
          iso(r.created_at),
          r.actor_name,
          r.actor_email,
          r.action,
          r.target_type,
          r.target_id,
          r.ip,
          JSON.stringify(data),
        ]
          .map(csvCell)
          .join(','),
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-log-${stamp}.csv"`)
      .header('x-content-type-options', 'nosniff')
      .send(`\uFEFF${lines.join('\r\n')}\r\n`);
  }
}
