import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  PROVISIONAL,
  ROLE_RANK,
  TIMINGS,
  type PageAction,
  type PageRole,
  type TeamspaceMemberRole,
} from '@libro/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CONNECTIONS, DB } from '../infra/tokens.js';
import type { Connections } from '../infra/connections.js';
import { DomainError } from '../errors/domain-error.js';
import {
  decide,
  effectiveRole,
  type Decision,
  type PermFacts,
  type PolicyOptions,
} from './policy.js';

// 04 §7 권한 모듈. REST·이벤트 WS·공동 편집·검색이 모두 이 클래스를 쓴다 (규칙 1: can() 한 곳).
// 캐시(05 §5): perm:epoch:{ws}, perm:subj:{ws}:{epoch}:{user}, perm:grants:{ws}:{epoch}:{user}, perm:role:{ws}:{epoch}:{user}:{page}

export const COLLAB_PERM_CHANNEL = 'libro:collab:perm';
export const epochKey = (ws: string) => `perm:epoch:${ws}`;
const RANK_TO_ROLE: Record<number, PageRole> = { 1: 'view', 2: 'comment', 3: 'edit', 4: 'full' };

/** 권한 판단 주체 (Actor의 부분집합. gateway·collab은 티켓에서 만든다) */
export interface PermSubject {
  userId: string;
  workspaceId: string;
}

/** 사용자 소속 (그룹·팀스페이스) */
export interface Subjects {
  groups: string[];
  /** teamspaceId → 역할 (그룹 경유 포함, owner 우선) */
  teamspaces: Record<string, TeamspaceMemberRole>;
}

/** 04 §7.3 목록 필터 값 */
export interface Visibility {
  userId: string;
  grantPages: string[];
  memberTeamspaces: string[];
  openTeamspaces: string[];
  ownedTeamspaces: string[];
  /** 삭제된 팀스페이스 (경로 부여가 있어도 숨긴다) */
  deletedTeamspaces: string[];
}

/** 권한 변경 범위 (perm.changed, 04 §6.2) */
export type PermChangeScope =
  { pageIds: string[] } | { scope: 'workspace' } | { userIds: string[] };

type PageRow = {
  id: string;
  workspace_id: string;
  teamspace_id: string | null;
  owner_user_id: string | null;
  kind: string;
  database_id: string | null;
  inherit_path: string[];
  boundary_page_id: string | null;
  deleted_at: Date | null;
  locked_at: Date | null;
};

@Injectable()
export class PermissionService {
  private readonly redis: Redis;
  readonly options: PolicyOptions = { teamspaceOwnerSeesAll: PROVISIONAL.teamspaceOwnerSeesAll };
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONNECTIONS) conn: Pick<Connections, 'redis'>,
  ) {
    this.redis = conn.redis;
  }

  // ── 에포크 ─────────────────────────────────────────────
  async epoch(ws: string): Promise<number> {
    return Number((await this.redis.get(epochKey(ws))) ?? 0);
  }

  /**
   * 권한에 영향을 주는 변경을 커밋한 뒤 부른다 (부여, 상속, 이동, 멤버, 그룹, 비활성, 휴지통, 잠금, 보관).
   * 에포크 +1로 캐시 전체 무효화 + collab에 재평가 요청 (04 §6.2, §7.4)
   */
  async changed(ws: string, scope: PermChangeScope): Promise<void> {
    await this.redis.incr(epochKey(ws));
    await this.redis.publish(COLLAB_PERM_CHANNEL, JSON.stringify({ workspaceId: ws, ...scope }));
  }

  // ── subjects ───────────────────────────────────────────
  async subjects(s: PermSubject, epoch?: number): Promise<Subjects> {
    const e = epoch ?? (await this.epoch(s.workspaceId));
    const key = `perm:subj:${s.workspaceId}:${e}:${s.userId}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached) as Subjects;
    const groups = (
      await this.db.execute<{ id: string }>(sql`
        SELECT g.id FROM group_members gm JOIN groups g ON g.id = gm.group_id
         WHERE gm.user_id = ${s.userId} AND g.workspace_id = ${s.workspaceId}`)
    ).rows.map((r) => r.id);
    const ts = (
      await this.db.execute<{ teamspace_id: string; owner: boolean }>(sql`
        SELECT tm.teamspace_id, bool_or(tm.role = 'owner') AS owner
          FROM teamspace_members tm JOIN teamspaces t ON t.id = tm.teamspace_id
         WHERE t.workspace_id = ${s.workspaceId} AND t.deleted_at IS NULL
           AND ((tm.subject_type = 'user' AND tm.subject_id = ${s.userId})
             OR (tm.subject_type = 'group' AND tm.subject_id = ANY(${uuidArray(groups)})))
         GROUP BY tm.teamspace_id`)
    ).rows;
    const out: Subjects = {
      groups,
      teamspaces: Object.fromEntries(ts.map((r) => [r.teamspace_id, r.owner ? 'owner' : 'member'])),
    };
    await this.redis.set(key, JSON.stringify(out), 'EX', TIMINGS.permSubjectsTtlSec);
    return out;
  }

  /** 사용자 subjects에 대한 부여 조건 (05 §4.3·§4.4) */
  private subjectMatch(s: PermSubject, subj: Subjects): SQL {
    return sql`((g.subject_type = 'user' AND g.subject_id = ${s.userId})
      OR (g.subject_type = 'workspace' AND g.subject_id = ${s.workspaceId})
      OR (g.subject_type = 'group' AND g.subject_id = ANY(${uuidArray(subj.groups)}))
      OR (g.subject_type = 'teamspace' AND g.subject_id = ANY(${uuidArray(Object.keys(subj.teamspaces))})))`;
  }

  /** 사용자·워크스페이스 멤버십이 활성인가 (규칙 1, 비활성 사용자) */
  async userActive(s: PermSubject): Promise<boolean> {
    const { rows } = await this.db.execute<{ ok: boolean }>(sql`
      SELECT (u.deactivated_at IS NULL AND m.deactivated_at IS NULL) AS ok
        FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${s.workspaceId}
       WHERE u.id = ${s.userId}`);
    return rows[0]?.ok === true;
  }

  // ── 단일 페이지 ────────────────────────────────────────
  /** 페이지 사실 수집 (DB 행은 kind=row면 DB 페이지 기준 — 03 §20 규칙 7) */
  async facts(s: PermSubject, pageId: string): Promise<PermFacts | null> {
    if (!isUuid(pageId)) return null;
    const load = async (id: string) =>
      (
        await this.db.execute<PageRow>(sql`
          SELECT id, workspace_id, teamspace_id, owner_user_id, kind, database_id, inherit_path, boundary_page_id, deleted_at, locked_at
            FROM pages WHERE id = ${id} AND workspace_id = ${s.workspaceId}`)
      ).rows[0];
    const page = await load(pageId);
    if (!page) return null;
    const basis = page.kind === 'row' && page.database_id ? await load(page.database_id) : page;
    if (!basis) return null;
    const [active, subj] = await Promise.all([this.userActive(s), this.subjects(s)]);
    let teamspace: PermFacts['teamspace'] = null;
    if (basis.teamspace_id) {
      const { rows } = await this.db.execute<{
        visibility: 'open' | 'closed';
        member_role: PageRole;
        nonmember_role: 'none' | 'view' | 'comment';
        archived_at: Date | null;
        deleted_at: Date | null;
      }>(sql`SELECT visibility, member_role, nonmember_role, archived_at, deleted_at FROM teamspaces
              WHERE id = ${basis.teamspace_id} AND workspace_id = ${s.workspaceId}`);
      const t = rows[0];
      if (!t || t.deleted_at) return null;
      teamspace = {
        visibility: t.visibility,
        memberRole: t.member_role,
        nonmemberRole: t.nonmember_role,
        archived: !!t.archived_at,
      };
    }
    const { rows: g } = await this.db.execute<{ rank: number | null }>(sql`
      SELECT max(role_rank(g.role))::int AS rank FROM page_grants g
       WHERE g.workspace_id = ${s.workspaceId} AND g.page_id = ANY(${uuidArray(basis.inherit_path)})
         AND ${this.subjectMatch(s, subj)}`);
    const rank = g[0]?.rank ?? null;
    return {
      userId: s.userId,
      userActive: active,
      page: {
        deleted: !!page.deleted_at || !!basis.deleted_at,
        locked: !!page.locked_at,
        atRoot: basis.boundary_page_id === null,
        teamspaceId: basis.teamspace_id,
        ownerUserId: basis.owner_user_id,
      },
      teamspace,
      teamspaceRole: basis.teamspace_id ? (subj.teamspaces[basis.teamspace_id] ?? null) : null,
      grantRole: rank ? (RANK_TO_ROLE[rank] ?? null) : null,
    };
  }

  /** can(actor, action, page) (04 §7.2) */
  async can(s: PermSubject, action: PageAction, pageId: string): Promise<Decision> {
    const f = await this.facts(s, pageId);
    if (!f) return { allowed: false, reason: 'not_found', role: null };
    return decide(action, f, this.options);
  }

  /** 허용이 아니면 404(볼 수 없음) / 403(역할 부족) / 409 PAGE_LOCKED */
  async assert(s: PermSubject, action: PageAction, pageId: string): Promise<PageRole> {
    const d = await this.can(s, action, pageId);
    if (d.allowed) return d.role;
    if (d.reason === 'not_found') throw new DomainError('NOT_FOUND');
    if (d.reason === 'locked') throw new DomainError('PAGE_LOCKED');
    throw new DomainError('FORBIDDEN');
  }

  /**
   * 페이지의 유효 역할(휴지통이 아닌 페이지 기준, 볼 수 없으면 null). 에포크 캐시를 쓴다 (perm:role, 5분).
   * Gateway 이벤트 필터·collab 재평가처럼 자주 묻는 곳에서 쓴다
   */
  async pageRole(
    s: PermSubject,
    pageId: string,
    memo?: Map<string, PageRole | null>,
  ): Promise<PageRole | null> {
    if (memo?.has(pageId)) return memo.get(pageId)!;
    const e = await this.epoch(s.workspaceId);
    const key = `perm:role:${s.workspaceId}:${e}:${s.userId}:${pageId}`;
    const cached = await this.redis.get(key);
    let role: PageRole | null;
    if (cached !== null) role = cached === '-' ? null : (cached as PageRole);
    else {
      const d = await this.can(s, 'page.read', pageId);
      role = d.allowed ? d.role : null;
      await this.redis.set(key, role ?? '-', 'EX', TIMINGS.permRoleTtlSec);
    }
    memo?.set(pageId, role);
    return role;
  }

  /**
   * 가상의 위치에서의 역할 (이동 전 위치를 볼 수 있었는가 — page.removed_from_tree, 이동 미리보기)
   */
  async roleAt(
    s: PermSubject,
    p: {
      inheritPath: string[];
      atRoot: boolean;
      teamspaceId: string | null;
      ownerUserId: string | null;
    },
  ): Promise<PageRole | null> {
    const [active, subj] = await Promise.all([this.userActive(s), this.subjects(s)]);
    let teamspace: PermFacts['teamspace'] = null;
    if (p.teamspaceId) {
      const { rows } = await this.db.execute<{
        visibility: 'open' | 'closed';
        member_role: PageRole;
        nonmember_role: 'none' | 'view' | 'comment';
        archived_at: Date | null;
      }>(sql`SELECT visibility, member_role, nonmember_role, archived_at FROM teamspaces
              WHERE id = ${p.teamspaceId} AND workspace_id = ${s.workspaceId} AND deleted_at IS NULL`);
      const t = rows[0];
      if (!t) return null;
      teamspace = {
        visibility: t.visibility,
        memberRole: t.member_role,
        nonmemberRole: t.nonmember_role,
        archived: !!t.archived_at,
      };
    }
    const { rows: g } = await this.db.execute<{ rank: number | null }>(sql`
      SELECT max(role_rank(g.role))::int AS rank FROM page_grants g
       WHERE g.workspace_id = ${s.workspaceId} AND g.page_id = ANY(${uuidArray(p.inheritPath)})
         AND ${this.subjectMatch(s, subj)}`);
    const rank = g[0]?.rank ?? null;
    return effectiveRole(
      {
        userId: s.userId,
        userActive: active,
        page: {
          deleted: false,
          locked: false,
          atRoot: p.atRoot,
          teamspaceId: p.teamspaceId,
          ownerUserId: p.ownerUserId,
        },
        teamspace,
        teamspaceRole: p.teamspaceId ? (subj.teamspaces[p.teamspaceId] ?? null) : null,
        grantRole: rank ? (RANK_TO_ROLE[rank] ?? null) : null,
      },
      this.options,
    );
  }

  /** 휴지통 여부와 무관한 역할 (page.trashed 이벤트를 "볼 수 있던 사람"에게 보낼 때) */
  async roleIgnoringTrash(s: PermSubject, pageId: string): Promise<PageRole | null> {
    const f = await this.facts(s, pageId);
    return f ? effectiveRole(f, this.options) : null;
  }

  // ── 목록 필터 (04 §7.3) ─────────────────────────────────
  async visibility(s: PermSubject): Promise<Visibility> {
    const e = await this.epoch(s.workspaceId);
    const subj = await this.subjects(s, e);
    const gkey = `perm:grants:${s.workspaceId}:${e}:${s.userId}`;
    let grantPages: string[];
    const cached = await this.redis.get(gkey);
    if (cached) grantPages = JSON.parse(cached) as string[];
    else {
      grantPages = (
        await this.db.execute<{ page_id: string }>(sql`
          SELECT DISTINCT g.page_id FROM page_grants g
           WHERE g.workspace_id = ${s.workspaceId} AND ${this.subjectMatch(s, subj)}`)
      ).rows.map((r) => r.page_id);
      await this.redis.set(gkey, JSON.stringify(grantPages), 'EX', TIMINGS.permGrantsTtlSec);
    }
    const ts = (
      await this.db.execute<{
        id: string;
        visibility: string;
        nonmember_role: string;
        archived: boolean;
      }>(sql`
        SELECT id, visibility, nonmember_role, archived_at IS NOT NULL AS archived FROM teamspaces
         WHERE workspace_id = ${s.workspaceId} AND deleted_at IS NULL`)
    ).rows;
    const deletedTeamspaces = (
      await this.db.execute<{ id: string }>(
        sql`SELECT id FROM teamspaces WHERE workspace_id = ${s.workspaceId} AND deleted_at IS NOT NULL`,
      )
    ).rows.map((r) => r.id);
    const memberTeamspaces = ts.filter((t) => subj.teamspaces[t.id]).map((t) => t.id);
    const openTeamspaces = ts
      .filter(
        (t) => !subj.teamspaces[t.id] && t.visibility === 'open' && t.nonmember_role !== 'none',
      )
      .map((t) => t.id);
    const ownedTeamspaces = this.options.teamspaceOwnerSeesAll
      ? ts.filter((t) => subj.teamspaces[t.id] === 'owner').map((t) => t.id)
      : [];
    return {
      userId: s.userId,
      grantPages,
      memberTeamspaces,
      openTeamspaces,
      ownedTeamspaces,
      deletedTeamspaces,
    };
  }
}

/**
 * 04 §7.3 목록 권한 조건 (보기 이상만 거른다. 동작별 판정은 결과에 can()을 다시 쓴다).
 * alias: pages 또는 search_docs의 별칭 (둘 다 inherit_path·boundary_page_id·teamspace_id·owner_user_id를 가진다)
 */
export function visibleClause(alias: string, v: Visibility): SQL {
  const a = sql.raw(alias);
  return sql`(NOT (${a}.teamspace_id IS NOT NULL AND ${a}.teamspace_id = ANY(${uuidArray(v.deletedTeamspaces)})) AND (
       ${a}.inherit_path && ${uuidArray(v.grantPages)}
    OR (${a}.boundary_page_id IS NULL AND ${a}.teamspace_id = ANY(${uuidArray([...v.memberTeamspaces, ...v.openTeamspaces])}))
    OR (${a}.teamspace_id = ANY(${uuidArray(v.ownedTeamspaces)}))
    OR (${a}.owner_user_id = ${v.userId} AND ${a}.teamspace_id IS NULL AND ${a}.boundary_page_id IS NULL)
  ))`;
}

/** uuid[] 파라미터 (빈 배열도 타입이 맞게) */
export function uuidArray(ids: readonly string[]): SQL {
  return sql`${`{${ids.join(',')}}`}::uuid[]`;
}

/** text[] 파라미터 (drizzle은 JS 배열을 튜플로 펼치므로 배열 리터럴로 보낸다) */
export function textArray(items: readonly string[]): SQL {
  const lit = `{${items.map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
  return sql`${lit}::text[]`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
export { ROLE_RANK };
