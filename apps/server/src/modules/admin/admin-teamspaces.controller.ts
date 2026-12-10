import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  AdminTeamspaceListQuery,
  AdminTeamspaceListResponse,
  AdminTeamspaceResponse,
  UpdateAdminTeamspaceBody,
  WithSeq,
  type AdminTeamspaceDto,
  type TeamspaceVisibility,
  type UserRef,
} from '@libro/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { iso, isoOrNull } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { getTeamspace } from '../teamspaces/teamspace.repo.js';
import { TeamspacesService } from '../teamspaces/teamspaces.service.js';
import { UserRefs } from '../users/user-refs.js';
import { decodeCursor, encodeCursor, likeEscape } from './cursor.js';

type Row = {
  id: string;
  name: string;
  icon: string | null;
  visibility: TeamspaceVisibility;
  archived_at: Date | string | null;
  created_at: Date | string;
  owner_ids: string[];
  member_count: number;
  sort_name: string;
};

/**
 * ADM-02 팀스페이스 관리. 비공개 포함 목록(⁵ 이름·소유자·멤버 수만), 소유자 지정·보관·삭제,
 * D-ADM01 비공개 내용을 보려면 자기를 멤버로 추가(감사 로그)
 */
@Controller('admin/teamspaces')
export class AdminTeamspacesController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) private readonly conn: Connections,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(TeamspacesService) private readonly teamspaces: TeamspacesService,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  private async rows(a: Actor, where: SQL, limit: number): Promise<Row[]> {
    const { rows } = await this.db.execute<Row>(sql`
      SELECT t.id, t.name, t.icon, t.visibility, t.archived_at, t.created_at, lower(t.name) AS sort_name,
             ARRAY(SELECT tm.subject_id FROM teamspace_members tm
                    WHERE tm.teamspace_id = t.id AND tm.subject_type = 'user' AND tm.role = 'owner' ORDER BY tm.added_at)::text[] AS owner_ids,
             (SELECT count(*)::int FROM (
                SELECT tm.subject_id FROM teamspace_members tm WHERE tm.teamspace_id = t.id AND tm.subject_type = 'user'
                UNION
                SELECT gm.user_id FROM teamspace_members tm JOIN group_members gm ON gm.group_id = tm.subject_id
                 WHERE tm.teamspace_id = t.id AND tm.subject_type = 'group') x) AS member_count
        FROM teamspaces t
       WHERE t.workspace_id = ${a.workspaceId} AND t.deleted_at IS NULL AND ${where}
       ORDER BY lower(t.name), t.id LIMIT ${limit}`);
    return rows;
  }

  private async dtos(a: Actor, rows: Row[]): Promise<AdminTeamspaceDto[]> {
    const subj = await this.perms.subjects(a);
    const refs = await this.users.load(
      a.workspaceId,
      rows.flatMap((r) => r.owner_ids),
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      icon: r.icon,
      visibility: r.visibility,
      archivedAt: isoOrNull(r.archived_at),
      createdAt: iso(r.created_at),
      owners: r.owner_ids.map((id) => refs.get(id)).filter((u): u is UserRef => !!u),
      memberCount: r.member_count,
      isMember: !!subj.teamspaces[r.id],
    }));
  }

  private async one(a: Actor, id: string): Promise<AdminTeamspaceDto> {
    const [r] = await this.rows(a, sql`t.id = ${id}`, 1);
    if (!r) throw new DomainError('NOT_FOUND');
    return (await this.dtos(a, [r]))[0]!;
  }

  private async exists(a: Actor, id: string) {
    if (!(await getTeamspace(this.db, a.workspaceId, id))) throw new DomainError('NOT_FOUND');
  }

  private limit(a: Actor) {
    return rateLimit(this.conn.redis, 'admin-write', a.userId, 120, 60);
  }

  @Perm('workspace.manage')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(AdminTeamspaceListQuery)) q: z.output<typeof AdminTeamspaceListQuery>,
  ): Promise<AdminTeamspaceListResponse> {
    const conds: SQL[] = [sql`TRUE`];
    if (q.q) conds.push(sql`t.name ILIKE ${`%${likeEscape(q.q)}%`}`);
    if (q.archived === 'active') conds.push(sql`t.archived_at IS NULL`);
    if (q.archived === 'archived') conds.push(sql`t.archived_at IS NOT NULL`);
    const cur = decodeCursor(q.cursor, 2);
    if (cur) conds.push(sql`(lower(t.name), t.id) > (${cur[0]}, ${cur[1]}::uuid)`);
    const rows = await this.rows(a, sql.join(conds, sql` AND `), q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return respond(AdminTeamspaceListResponse, {
      items: await this.dtos(a, page),
      nextCursor: rows.length > q.limit && last ? encodeCursor([last.sort_name, last.id]) : null,
    });
  }

  @Perm('workspace.manage')
  @Patch(':id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateAdminTeamspaceBody)) body: UpdateAdminTeamspaceBody,
  ): Promise<AdminTeamspaceResponse> {
    await this.limit(a);
    await this.exists(a, id);
    let seq: number | null = null;
    if (body.ownerUserId) seq = (await this.teamspaces.assignOwner(a, id, body.ownerUserId)).seq;
    if (body.archived !== undefined)
      seq = (await this.teamspaces.setArchived(a, id, body.archived)).seq ?? seq;
    return respond(AdminTeamspaceResponse, { teamspace: await this.one(a, id), seq });
  }

  @Perm('workspace.manage')
  @Delete(':id')
  async remove(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<z.infer<typeof WithSeq>> {
    await this.limit(a);
    await this.exists(a, id);
    return respond(WithSeq, await this.teamspaces.remove(a, id));
  }

  /** D-ADM01 관리자가 자기를 멤버로 추가 (공개·비공개 모두, 감사 로그 teamspace.admin_joined) */
  @Perm('workspace.manage')
  @Post(':id/join-as-admin')
  @HttpCode(200)
  async joinAsAdmin(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdminTeamspaceResponse> {
    await this.limit(a);
    await this.exists(a, id);
    const { seq } = await this.teamspaces.adminJoin(a, id);
    return respond(AdminTeamspaceResponse, { teamspace: await this.one(a, id), seq });
  }
}
