import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { Database, DbOrTx } from '@libro/db';
import {
  CreateGroupBody,
  GroupDetailDto,
  GroupListQuery,
  GroupListResponse,
  GroupMembersBody,
  UpdateGroupBody,
  type GroupDto,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { audit } from '../../common/audit.js';
import { iso } from '../../common/db/time.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from '../../common/db/pg-error.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from '../users/user-refs.js';

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** WS-04 그룹. 목록·조회는 멤버 누구나(공유 대화상자), 관리는 관리자 */
@Controller('groups')
export class GroupsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  private async rows(ws: string, where = sql``, db: DbOrTx = this.db): Promise<GroupDto[]> {
    const { rows } = await db.execute<{
      id: string;
      name: string;
      external_id: string | null;
      n: number;
      created_at: Date | string;
    }>(sql`
      SELECT g.id, g.name, g.external_id, g.created_at,
             (SELECT count(*)::int FROM group_members gm JOIN users u ON u.id = gm.user_id JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = g.workspace_id WHERE gm.group_id = g.id AND u.deactivated_at IS NULL AND wm.deactivated_at IS NULL) AS n
        FROM groups g WHERE g.workspace_id = ${ws} ${where} ORDER BY lower(g.name)`);
    return rows.map((g) => ({
      id: g.id,
      name: g.name,
      externalId: g.external_id,
      memberCount: g.n,
      createdAt: iso(g.created_at),
    }));
  }

  private async detail(a: Actor, id: string): Promise<GroupDetailDto> {
    const [g] = await this.rows(a.workspaceId, sql`AND g.id = ${id}`);
    if (!g) throw new DomainError('NOT_FOUND');
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      email: string;
      department: string | null;
      avatar_key: string | null;
      avatar_version: number;
    }>(sql`
      SELECT u.id, u.name, u.email, u.department, u.avatar_key, u.avatar_version FROM group_members gm JOIN users u ON u.id = gm.user_id
        JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = ${a.workspaceId}
       WHERE gm.group_id = ${id} AND u.deactivated_at IS NULL AND wm.deactivated_at IS NULL ORDER BY u.name`);
    return {
      ...g,
      members: rows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        department: u.department,
        avatarUrl: this.users.avatarUrl({
          id: u.id,
          avatarKey: u.avatar_key,
          avatarVersion: u.avatar_version,
        }),
      })),
    };
  }

  @Perm('member')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(GroupListQuery)) q: z.output<typeof GroupListQuery>,
  ): Promise<GroupListResponse> {
    const where = q.q ? sql`AND g.name ILIKE ${`%${likeEscape(q.q)}%`}` : sql``;
    return respond(GroupListResponse, { items: await this.rows(a.workspaceId, where) });
  }

  @Perm('member')
  @Get(':id')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GroupDetailDto> {
    return respond(GroupDetailDto, await this.detail(a, id));
  }

  /** 대상은 이 워크스페이스의 활성 멤버만 */
  private async assertUsers(ws: string, ids: string[]) {
    if (!ids.length) return;
    const { rows } = await this.db.execute<{ id: string }>(sql`
      SELECT u.id FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
       WHERE u.id = ANY(${uuidArray(ids)}) AND u.deactivated_at IS NULL AND m.deactivated_at IS NULL`);
    if (rows.length !== new Set(ids).size)
      throw new DomainError('VALIDATION_FAILED', '추가할 수 없는 사용자가 있습니다');
  }

  /** WS-04 그룹 멤버가 바뀌면 그 그룹을 통한 유효 권한도 즉시 바뀐다 (에포크 + collab 재평가) */
  private async changed(a: Actor, userIds: string[]) {
    await this.perms.changed(a.workspaceId, userIds.length ? { userIds } : { scope: 'workspace' });
  }

  @Perm('workspace.manage')
  @WriteLimit('group-write')
  @Post()
  async create(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateGroupBody)) body: z.output<typeof CreateGroupBody>,
  ): Promise<GroupDetailDto> {
    const ws = a.workspaceId;
    await this.assertUsers(ws, body.userIds);
    const id = uuidv7();
    try {
      await this.db.transaction(async (tx) => {
        await tx.execute(
          sql`INSERT INTO groups (id, workspace_id, name) VALUES (${id}, ${ws}, ${body.name})`,
        );
        for (const u of new Set(body.userIds))
          await tx.execute(sql`INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${u})`);
        await audit(tx, {
          workspaceId: ws,
          actorId: a.userId,
          action: 'group.created',
          targetType: 'group',
          targetId: id,
          data: { name: body.name, members: body.userIds.length },
        });
      });
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new DomainError('GROUP_NAME_TAKEN');
      throw err;
    }
    await this.changed(a, body.userIds);
    return respond(GroupDetailDto, await this.detail(a, id));
  }

  @Perm('workspace.manage')
  @WriteLimit('group-write')
  @Patch(':id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateGroupBody)) body: UpdateGroupBody,
  ): Promise<GroupDetailDto> {
    try {
      const { rows } = await this.db.execute(
        sql`UPDATE groups SET name = ${body.name} WHERE workspace_id = ${a.workspaceId} AND id = ${id} RETURNING id`,
      );
      if (!rows.length) throw new DomainError('NOT_FOUND');
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw new DomainError('GROUP_NAME_TAKEN');
      throw err;
    }
    await audit(this.db, {
      workspaceId: a.workspaceId,
      actorId: a.userId,
      action: 'group.renamed',
      targetType: 'group',
      targetId: id,
      data: { name: body.name },
    });
    return respond(GroupDetailDto, await this.detail(a, id));
  }

  /** 삭제하면 그 그룹을 대상으로 한 팀스페이스 멤버십·페이지 부여도 지운다 */
  @Perm('workspace.manage')
  @WriteLimit('group-write')
  @Delete(':id')
  async remove(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true }> {
    const ws = a.workspaceId;
    const g = await this.detail(a, id);
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`DELETE FROM teamspace_members WHERE subject_type = 'group' AND subject_id = ${id}`,
      );
      await tx.execute(
        sql`DELETE FROM page_grants WHERE workspace_id = ${ws} AND subject_type = 'group' AND subject_id = ${id}`,
      );
      await tx.execute(sql`DELETE FROM groups WHERE workspace_id = ${ws} AND id = ${id}`);
      await audit(tx, {
        workspaceId: ws,
        actorId: a.userId,
        action: 'group.deleted',
        targetType: 'group',
        targetId: id,
        data: { name: g.name },
      });
    });
    await this.changed(a, []);
    return { deleted: true };
  }

  @Perm('workspace.manage')
  @WriteLimit('group-write')
  @Post(':id/members')
  async addMembers(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(GroupMembersBody)) body: GroupMembersBody,
  ): Promise<GroupDetailDto> {
    await this.detail(a, id);
    await this.assertUsers(a.workspaceId, body.userIds);
    for (const u of new Set(body.userIds))
      await this.db.execute(
        sql`INSERT INTO group_members (group_id, user_id) VALUES (${id}, ${u}) ON CONFLICT DO NOTHING`,
      );
    await audit(this.db, {
      workspaceId: a.workspaceId,
      actorId: a.userId,
      action: 'group.members_added',
      targetType: 'group',
      targetId: id,
      data: { userIds: body.userIds },
    });
    await this.changed(a, body.userIds);
    return respond(GroupDetailDto, await this.detail(a, id));
  }

  @Perm('workspace.manage')
  @WriteLimit('group-write')
  @Delete(':id/members')
  async removeMembers(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(GroupMembersBody)) body: GroupMembersBody,
  ): Promise<GroupDetailDto> {
    await this.detail(a, id);
    await this.db.execute(
      sql`DELETE FROM group_members WHERE group_id = ${id} AND user_id = ANY(${uuidArray(body.userIds)})`,
    );
    await audit(this.db, {
      workspaceId: a.workspaceId,
      actorId: a.userId,
      action: 'group.members_removed',
      targetType: 'group',
      targetId: id,
      data: { userIds: body.userIds },
    });
    await this.changed(a, body.userIds);
    return respond(GroupDetailDto, await this.detail(a, id));
  }
}
