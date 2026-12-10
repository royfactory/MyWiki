import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import {
  SetVerificationBody,
  VerificationListQuery,
  VerificationListResponse,
  VerificationMutationResponse,
  WorkspaceSettings,
  type PageIcon,
  type PageKind,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, visibleClause } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { teamspaceAccess } from '../teamspaces/teamspace.repo.js';
import { UserRefs } from '../users/user-refs.js';
import {
  blockHashes,
  loadVerification,
  toVerificationDto,
  verificationStatus,
} from './verification.repo.js';

/** VRF-01·03 문서 검증 (04 §9.2) */
@Controller()
export class VerificationsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(Publisher) private readonly publisher: Publisher,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  /** 검증 (다시 검증하면 기준 내용·만료·알림 기록을 새로) */
  @Perm('page.verify', { page: 'params.id' })
  @WriteLimit('verify')
  @Put('pages/:id/verification')
  async verify(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(SetVerificationBody)) body: SetVerificationBody,
  ): Promise<VerificationMutationResponse> {
    const ws = a.workspaceId;
    const verifierId = (body.verifierId ?? a.userId).toLowerCase();
    if (verifierId !== a.userId) {
      const ok = await this.perms.userActive({ userId: verifierId, workspaceId: ws });
      if (!ok || !(await this.perms.pageRole({ userId: verifierId, workspaceId: ws }, id)))
        throw new DomainError(
          'VALIDATION_FAILED',
          '이 페이지를 볼 수 있는 멤버만 검증자로 지정할 수 있습니다',
        );
    }
    const { rows: w } = await this.db.execute<{ settings: unknown }>(
      sql`SELECT settings FROM workspaces WHERE id = ${ws}`,
    );
    const months =
      body.expiresInMonths ?? WorkspaceSettings.parse(w[0]?.settings ?? {}).reviewMonths;
    const { rows: d } = await this.db.execute<{
      content_json: JSONContent | null;
      content_hash: string | null;
    }>(
      sql`SELECT content_json, content_hash FROM page_documents WHERE workspace_id = ${ws} AND page_id = ${id}`,
    );
    const blocks = blockHashes(d[0]?.content_json);
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(sql`
        INSERT INTO page_verifications (page_id, workspace_id, verifier_id, verified_at, expires_at, content_hash_at_verify, modified_after, verified_blocks, notified_14d_at, notified_due_at)
        VALUES (${id}, ${ws}, ${verifierId}, now(), now() + make_interval(months => ${months}), ${d[0]?.content_hash ?? null}, false, ${JSON.stringify(blocks)}::jsonb, NULL, NULL)
        ON CONFLICT (page_id) DO UPDATE SET verifier_id = EXCLUDED.verifier_id, verified_at = EXCLUDED.verified_at, expires_at = EXCLUDED.expires_at,
          content_hash_at_verify = EXCLUDED.content_hash_at_verify, modified_after = false, verified_blocks = EXCLUDED.verified_blocks,
          notified_14d_at = NULL, notified_due_at = NULL`);
      await tx.execute(
        sql`UPDATE search_docs SET verified = true WHERE workspace_id = ${ws} AND page_id = ${id}`,
      );
      const v = await loadVerification(tx, this.users, ws, id);
      ev.emit(
        ws,
        'verification.changed',
        { kind: 'pages', pageIds: [id] },
        { pageId: id, verification: v },
      );
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'page.verified',
        targetType: 'page',
        targetId: id,
        data: { verifierId, months },
      });
      return v;
    });
    return respond(VerificationMutationResponse, { verification: result, seq: events[0]!.seq });
  }

  @Perm('page.verify', { page: 'params.id' })
  @WriteLimit('verify')
  @Delete('pages/:id/verification')
  async unverify(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VerificationMutationResponse> {
    const ws = a.workspaceId;
    const { events } = await this.publisher.run(async (tx, ev) => {
      const { rows } = await tx.execute(
        sql`DELETE FROM page_verifications WHERE workspace_id = ${ws} AND page_id = ${id} RETURNING page_id`,
      );
      if (!rows.length) throw new DomainError('NOT_FOUND');
      await tx.execute(
        sql`UPDATE search_docs SET verified = false WHERE workspace_id = ${ws} AND page_id = ${id}`,
      );
      ev.emit(
        ws,
        'verification.changed',
        { kind: 'pages', pageIds: [id] },
        { pageId: id, verification: null },
      );
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'page.unverified',
        targetType: 'page',
        targetId: id,
        data: {},
      });
    });
    return respond(VerificationMutationResponse, { verification: null, seq: events[0]!.seq });
  }

  /** VRF-03 팀스페이스 검증 현황 (볼 수 있는 페이지만) */
  @Perm('member')
  @Get('teamspaces/:id/verifications')
  async list(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) tsId: string,
    @Query(new ZodPipe(VerificationListQuery)) q: z.output<typeof VerificationListQuery>,
  ): Promise<VerificationListResponse> {
    const ws = a.workspaceId;
    const acc = await teamspaceAccess(this.db, this.perms, a, tsId);
    if (!acc.canSeeContent) throw new DomainError('FORBIDDEN');
    const vis = await this.perms.visibility(a);
    const { rows } = await this.db.execute<{
      id: string;
      title: string;
      icon: PageIcon | null;
      kind: PageKind;
      updated_at: Date | string;
      verifier_id: string | null;
      verified_at: Date | string | null;
      expires_at: Date | string | null;
      modified_after: boolean | null;
    }>(sql`
      SELECT p.id, p.title, p.icon, p.kind, p.updated_at, v.verifier_id, v.verified_at, v.expires_at, v.modified_after
        FROM pages p LEFT JOIN page_verifications v ON v.page_id = p.id
       WHERE p.workspace_id = ${ws} AND p.teamspace_id = ${tsId} AND p.deleted_at IS NULL AND p.kind <> 'row' AND ${visibleClause('p', vis)}
       LIMIT 5000`);
    const counts = { verified: 0, expiring: 0, expired: 0, unverified: 0 };
    const all = rows.map((r) => {
      const status = r.verified_at ? verificationStatus(r.expires_at) : ('unverified' as const);
      counts[status]++;
      return { r, status };
    });
    const sel = all.filter((x) => !q.status || x.status === q.status);
    const t = (x: Date | string | null) => (x ? new Date(x).getTime() : Number.POSITIVE_INFINITY);
    sel.sort((x, y) =>
      q.sort === 'title'
        ? x.r.title.localeCompare(y.r.title, 'ko')
        : q.sort === 'updated'
          ? t(y.r.updated_at) - t(x.r.updated_at)
          : t(x.r.expires_at) - t(y.r.expires_at) || x.r.title.localeCompare(y.r.title, 'ko'),
    );
    const top = sel.slice(0, 500);
    const refs = await this.users.load(
      ws,
      top.map((x) => x.r.verifier_id),
    );
    const teamspace = { id: acc.row.id, name: acc.row.name, icon: acc.row.icon };
    return respond(VerificationListResponse, {
      counts,
      items: top.map(({ r, status }) => ({
        page: { id: r.id, title: r.title, icon: r.icon, kind: r.kind, teamspace },
        status,
        verification: r.verified_at
          ? toVerificationDto(
              {
                verifier_id: r.verifier_id,
                verified_at: r.verified_at,
                expires_at: r.expires_at,
                modified_after: !!r.modified_after,
              },
              refs.get(r.verifier_id ?? '') ?? null,
            )
          : null,
      })),
    });
  }
}
