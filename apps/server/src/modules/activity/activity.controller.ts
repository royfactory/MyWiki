import { Controller, Get, Inject, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { Database } from '@libro/db';
import {
  PageActivityQuery,
  PageActivityResponse,
  type PageActivityAction,
  type PageActivityData,
  type PageActivityItem,
  type PageActivityPlace,
  type PageRole,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { decodeCursor, encodeCursor } from '../admin/cursor.js';
import { UserRefs } from '../users/user-refs.js';

// VRF-01 페이지 활동 기록 (04 §9.2): audit_logs에서 target = 이 페이지인 페이지 수준 기록만, 최신순.
// 감사 로그 data는 그대로 내보내지 않는다 — 종류별로 정한 필드만, 다른 페이지(이동 전후 상위)는
// 보는 사람이 볼 수 있을 때만 제목을 싣는다(아니면 hidden).

/** 감사 action → 활동 action (같은 것은 그대로) */
const SOURCE: Record<string, PageActivityAction> = {
  'page.verified': 'page.verified',
  'page.unverified': 'page.unverified',
  'page.locked': 'page.locked',
  'page.unlocked': 'page.unlocked',
  'page.moved': 'page.moved',
  'page.moved_across': 'page.moved',
  'page.inherit_changed': 'page.inherit_changed',
  'page.grant_added': 'page.grant_added',
  'page.grant_changed': 'page.grant_changed',
  'page.grant_removed': 'page.grant_removed',
  'page.version_restored': 'page.version_restored',
  'page.trashed': 'page.trashed',
  'page.restored': 'page.restored',
  'page.imported': 'page.imported',
  'page.exported': 'page.exported',
  'db.csv_imported': 'db.csv_imported',
  'db.csv_exported': 'page.exported',
};
const SOURCE_ACTIONS = Object.keys(SOURCE);

type Row = {
  id: string;
  actor_id: string | null;
  action: string;
  data: Record<string, unknown> | null;
  created_at: Date;
  micros: string;
};
type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
const ROLES = new Set(['view', 'comment', 'edit', 'full']);
const role = (v: unknown) => (typeof v === 'string' && ROLES.has(v) ? (v as PageRole) : undefined);
const SUBJECTS = new Set(['user', 'group', 'teamspace', 'workspace']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined);
const parentOf = (v: unknown) => uuid((v as Raw | null | undefined)?.parentId);

@Controller('pages')
export class ActivityController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(UserRefs) private readonly users: UserRefs,
  ) {}

  @Perm('page.read', { page: 'params.id' })
  @Get(':id/activity')
  async list(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(PageActivityQuery)) q: z.output<typeof PageActivityQuery>,
  ): Promise<PageActivityResponse> {
    const ws = a.workspaceId;
    const pageId = id.toLowerCase();
    const cur = decodeCursor(q.cursor, 2);
    if (cur && (!/^\d+$/.test(cur[0]!) || !UUID.test(cur[1]!)))
      throw new DomainError('VALIDATION_FAILED', '커서가 올바르지 않습니다');
    const { rows } = await this.db.execute<Row>(sql`
      SELECT l.id, l.actor_id, l.action, l.data, l.created_at,
             (extract(epoch FROM l.created_at) * 1000000)::bigint::text AS micros
        FROM audit_logs l
       WHERE l.workspace_id = ${ws} AND l.target_type = 'page' AND l.target_id = ${pageId}
         AND l.action = ANY(${`{${SOURCE_ACTIONS.join(',')}}`}::text[])
         ${cur ? sql`AND ((extract(epoch FROM l.created_at) * 1000000)::bigint, l.id) < (${cur[0]}::bigint, ${cur[1]}::uuid)` : sql``}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ${q.limit + 1}`);
    const page = rows.slice(0, q.limit);

    // 다른 페이지(이동 전·후 상위) 제목: 보는 사람이 볼 수 있을 때만
    const parentIds = new Set<string>();
    for (const r of page)
      if (SOURCE[r.action] === 'page.moved' || r.action === 'page.restored') {
        const p1 = parentOf(r.data?.from);
        const p2 = parentOf(r.data?.to);
        if (p1) parentIds.add(p1);
        if (p2) parentIds.add(p2);
      }
    const roles = await this.perms.pageRoles(a, [...parentIds]);
    const visible = [...parentIds].filter((p) => roles.get(p));
    const titles = new Map<string, string>();
    if (visible.length) {
      const { rows: t } = await this.db.execute<{ id: string; title: string }>(sql`
        SELECT id, title FROM pages WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(visible)})`);
      for (const x of t) titles.set(x.id, x.title);
    }
    const place = (v: unknown): PageActivityPlace => {
      const p = parentOf(v);
      if (!p) return { parentId: null, title: null, hidden: false };
      return titles.has(p)
        ? { parentId: p, title: titles.get(p)!, hidden: false }
        : { parentId: null, title: null, hidden: true };
    };

    // 부여 대상 이름 (사용자·그룹·팀스페이스) — 공유 화면(GET /pages/:id/access, page.read)과 같은 정보
    const subj = new Map<string, Set<string>>();
    for (const r of page)
      if (r.action.startsWith('page.grant_')) {
        const t = str(r.data?.subjectType);
        const sid = uuid(r.data?.subjectId);
        if (t && sid && t !== 'workspace') {
          if (!subj.has(t)) subj.set(t, new Set());
          subj.get(t)!.add(sid);
        }
      }
    const names = await this.subjectNames(ws, subj);

    const refs = await this.users.load(
      ws,
      page.map((r) => r.actor_id),
    );
    const items: PageActivityItem[] = page.map((r) => {
      const action = SOURCE[r.action]!;
      const d: Raw = r.data ?? {};
      const data: PageActivityData = {};
      switch (r.action) {
        case 'page.verified':
          if (int(d.months) !== undefined) data.months = int(d.months)!;
          break;
        case 'page.moved':
        case 'page.moved_across':
          data.from = place(d.from);
          data.to = place(d.to);
          data.acrossTeamspaces = r.action === 'page.moved_across';
          if (int(d.count) !== undefined) data.count = int(d.count)!;
          break;
        case 'page.inherit_changed':
          if (typeof d.inherit === 'boolean') data.inherit = d.inherit;
          if (int(d.copied) !== undefined) data.copied = int(d.copied)!;
          break;
        case 'page.grant_added':
        case 'page.grant_changed':
        case 'page.grant_removed': {
          const r2 = role(r.action === 'page.grant_changed' ? d.to : d.role);
          if (r2) data.role = r2;
          if (r.action === 'page.grant_changed' && role(d.from)) data.fromRole = role(d.from)!;
          const t = str(d.subjectType);
          const sid = uuid(d.subjectId);
          if (t && sid && SUBJECTS.has(t))
            data.subject = {
              type: t as 'user' | 'group' | 'teamspace' | 'workspace',
              id: sid,
              name: t === 'workspace' ? null : (names.get(`${t}:${sid}`) ?? null),
            };
          break;
        }
        case 'page.version_restored':
          if (uuid(d.versionId)) data.versionId = uuid(d.versionId)!;
          break;
        case 'page.trashed':
          if (int(d.count) !== undefined) data.count = int(d.count)!;
          break;
        case 'page.restored':
          if (int(d.count) !== undefined) data.count = int(d.count)!;
          data.to = place(d.to);
          break;
        case 'page.imported': {
          if (str(d.kind)) data.kind = str(d.kind)!;
          const target = (d.target ?? {}) as Raw;
          if (str(target.mode)) data.mode = str(target.mode)!;
          if (d.retry === true) data.retry = true;
          break;
        }
        case 'page.exported':
          if (str(d.kind)) data.kind = str(d.kind)!;
          if (d.retry === true) data.retry = true;
          break;
        case 'db.csv_exported':
          data.kind = 'csv';
          break;
        case 'db.csv_imported':
          data.kind = 'csv';
          if (str(d.mode)) data.mode = str(d.mode)!;
          if (int(d.rows) !== undefined) data.count = int(d.rows)!;
          break;
      }
      return {
        id: r.id,
        action,
        actor: r.actor_id ? (refs.get(r.actor_id) ?? null) : null,
        createdAt: iso(r.created_at),
        data,
      };
    });
    const last = page.at(-1);
    return respond(PageActivityResponse, {
      items,
      nextCursor: rows.length > q.limit && last ? encodeCursor([last.micros, last.id]) : null,
    });
  }

  private async subjectNames(ws: string, subj: Map<string, Set<string>>) {
    const out = new Map<string, string>();
    const q = async (type: string, table: 'users' | 'groups' | 'teamspaces') => {
      const ids = [...(subj.get(type) ?? [])];
      if (!ids.length) return;
      const { rows } = await this.db.execute<{ id: string; name: string }>(
        table === 'users'
          ? sql`SELECT u.id, u.name FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${ws}
                 WHERE u.id = ANY(${uuidArray(ids)})`
          : table === 'groups'
            ? sql`SELECT id, name FROM groups WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ids)})`
            : sql`SELECT id, name FROM teamspaces WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ids)}) AND deleted_at IS NULL`,
      );
      for (const r of rows) out.set(`${type}:${r.id}`, r.name);
    };
    await Promise.all([q('user', 'users'), q('group', 'groups'), q('teamspace', 'teamspaces')]);
    return out;
  }
}
