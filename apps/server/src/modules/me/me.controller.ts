import { Controller, Get, Inject } from '@nestjs/common';
import type { Database } from '@libro/db';
import { BootstrapResponse, MeDto, type PageIcon, type TeamspaceMemberRole } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, SIGNER } from '../../common/infra/tokens.js';
import type { UrlSigner } from '../../common/security/url-signer.js';
import { workspaceLogoUrl } from '../admin/logo.js';
import {
  PermissionService,
  uuidArray,
  visibleClause,
} from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { loadMe, loadWorkspace } from './me.repo.js';
import { UserRefs } from '../users/user-refs.js';

@Controller()
export class MeController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(SIGNER) private readonly signer: UrlSigner,
  ) {}

  /** AUTH-04 나 */
  @Perm('self')
  @Get('me')
  async me(@CurrentActor() a: Actor): Promise<MeDto> {
    const me = await loadMe(this.db, a.workspaceId, a.userId, (u) => this.users.avatarUrl(u));
    if (!me) throw new DomainError('UNAUTHENTICATED');
    return respond(MeDto, me);
  }

  /** 04 §9.3 부트스트랩: 나, 워크스페이스, 내 팀스페이스, 즐겨찾기, 안 읽은 알림 수, 이벤트 커서 */
  @Perm('self')
  @Get('bootstrap')
  async bootstrap(@CurrentActor() a: Actor): Promise<BootstrapResponse> {
    const ws = a.workspaceId;
    const [me, workspace, vis, subj] = await Promise.all([
      loadMe(this.db, ws, a.userId, (u) => this.users.avatarUrl(u)),
      loadWorkspace(this.db, ws, (id, key) => workspaceLogoUrl(this.signer, id, key)),
      this.perms.visibility(a),
      this.perms.subjects(a),
    ]);
    if (!me || !workspace) throw new DomainError('UNAUTHENTICATED');
    // 볼 수 있는 팀스페이스: 공개 전부 + 멤버인 비공개 (WS-02). 사용자 순서(user_tree_state)가 있으면 따른다
    const memberIds = Object.keys(subj.teamspaces);
    const { rows: ts } = await this.db.execute<{
      id: string;
      name: string;
      icon: string | null;
      visibility: 'open' | 'closed';
      archived: boolean;
      hidden: boolean;
      ord: number | null;
    }>(sql`
      SELECT t.id, t.name, t.icon, t.visibility, t.archived_at IS NOT NULL AS archived,
             (t.id = ANY(COALESCE(s.hidden_teamspaces, '{}'::uuid[]))) AS hidden,
             array_position(s.teamspace_order, t.id::text) AS ord
        FROM teamspaces t
        LEFT JOIN user_tree_state s ON s.user_id = ${a.userId} AND s.workspace_id = ${ws}
       WHERE t.workspace_id = ${ws} AND t.deleted_at IS NULL AND t.archived_at IS NULL
         AND (t.visibility = 'open' OR t.id = ANY(${uuidArray(memberIds)}))
       ORDER BY ord NULLS LAST, (t.id = ANY(${uuidArray(memberIds)})) DESC, t.name`);
    const { rows: favs } = await this.db.execute<{
      page_id: string;
      title: string;
      icon: PageIcon | null;
      sort_key: string;
    }>(sql`
      SELECT f.page_id, p.title, p.icon, f.sort_key FROM favorites f JOIN pages p ON p.id = f.page_id
       WHERE f.workspace_id = ${ws} AND f.user_id = ${a.userId} AND p.workspace_id = ${ws} AND p.deleted_at IS NULL
         AND ${visibleClause('p', vis)}
       ORDER BY f.sort_key`);
    const { rows: counts } = await this.db.execute<{ unread: number; seq: string | null }>(sql`
      SELECT (SELECT count(*)::int FROM notifications WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL) AS unread,
             (SELECT seq FROM workspace_event_counters WHERE workspace_id = ${ws}) AS seq`);
    return respond(BootstrapResponse, {
      me,
      workspace,
      teamspaces: ts.map((t, i) => ({
        id: t.id,
        name: t.name,
        icon: t.icon,
        visibility: t.visibility,
        myRole: (subj.teamspaces[t.id] as TeamspaceMemberRole | undefined) ?? null,
        sortKey: `a${String(i).padStart(4, '0')}`,
        archived: t.archived,
        hidden: t.hidden,
      })),
      favorites: favs.map((f) => ({
        pageId: f.page_id,
        title: f.title,
        icon: f.icon,
        sortKey: f.sort_key,
      })),
      unreadNotifications: counts[0]?.unread ?? 0,
      eventCursor: Number(counts[0]?.seq ?? 0),
    });
  }
}
