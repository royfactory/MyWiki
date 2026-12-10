import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { Database } from '@libro/db';
import { UserSearchQuery, UserSearchResponse } from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import type { Connections } from '../../common/infra/connections.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from './user-refs.js';

/** LIKE 특수 문자 이스케이프 */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** LINK-01 · PERM-04 · WS-03 사용자 자동완성 (같은 워크스페이스 활성 멤버만) */
@Controller('users')
export class UsersController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(CONNECTIONS) private readonly conn: Connections,
  ) {}

  @Perm('member')
  @Get()
  async search(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(UserSearchQuery)) q: z.output<typeof UserSearchQuery>,
  ): Promise<UserSearchResponse> {
    await rateLimit(this.conn.redis, 'user-search', a.userId, 120, 60);
    const pat = `%${likeEscape(q.q)}%`;
    const prefix = `${likeEscape(q.q)}%`;
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      email: string;
      department: string | null;
      title: string | null;
      avatar_key: string | null;
      avatar_version: number;
    }>(sql`
      SELECT u.id, u.name, u.email, u.department, u.title, u.avatar_key, u.avatar_version
        FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${a.workspaceId}
       WHERE u.deactivated_at IS NULL AND m.deactivated_at IS NULL
         ${q.q ? sql`AND (u.name ILIKE ${pat} OR u.name_en ILIKE ${pat} OR u.email::text ILIKE ${pat})` : sql``}
       ORDER BY (u.name ILIKE ${prefix} OR u.email::text ILIKE ${prefix}) DESC, u.name, u.id
       LIMIT ${q.limit}`);
    return respond(UserSearchResponse, {
      items: rows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        department: u.department,
        title: u.title,
        avatarUrl: this.users.avatarUrl({
          id: u.id,
          avatarKey: u.avatar_key,
          avatarVersion: u.avatar_version,
        }),
      })),
    });
  }
}
