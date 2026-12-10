import type { DbOrTx } from '@libro/db';
import type {
  PageCover,
  PageFont,
  PageIcon,
  PageKind,
  PagePlacement,
  TreeItem,
  TreeItemEvent,
} from '@libro/shared';
import { generateKeyBetween } from 'fractional-indexing';
import { sql, type SQL } from 'drizzle-orm';
import { DomainError } from '../../common/errors/domain-error.js';
import {
  uuidArray,
  visibleClause,
  type Visibility,
} from '../../common/permission/permission.service.js';

// 페이지 리포지토리. 모든 함수의 첫 인자(db 다음)는 workspaceId (04 §5.4)

export type PageRow = {
  id: string;
  workspace_id: string;
  teamspace_id: string | null;
  owner_user_id: string | null;
  parent_id: string | null;
  sort_key: string;
  kind: PageKind;
  database_id: string | null;
  is_inline_db: boolean;
  title: string;
  icon: PageIcon | null;
  cover: PageCover | null;
  full_width: boolean;
  small_text: boolean;
  font: PageFont;
  locked_at: Date | null;
  locked_by: string | null;
  inherit: boolean;
  boundary_page_id: string | null;
  inherit_path: string[];
  ancestor_ids: string[];
  depth: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
};

const COLS =
  sql.raw(`id, workspace_id, teamspace_id, owner_user_id, parent_id, sort_key, kind, database_id, is_inline_db,
  title, icon, cover, full_width, small_text, font, locked_at, locked_by, inherit, boundary_page_id, inherit_path,
  ancestor_ids, depth, created_by, updated_by, created_at, updated_at, deleted_at`);

export async function getPage(
  db: DbOrTx,
  ws: string,
  id: string,
  opts: { forUpdate?: boolean } = {},
): Promise<PageRow | null> {
  const { rows } = await db.execute<PageRow>(sql`
    SELECT ${COLS} FROM pages WHERE workspace_id = ${ws} AND id = ${id} ${opts.forUpdate ? sql`FOR UPDATE` : sql``}`);
  return rows[0] ?? null;
}

export async function getPages(db: DbOrTx, ws: string, ids: string[]): Promise<PageRow[]> {
  if (!ids.length) return [];
  const { rows } = await db.execute<PageRow>(
    sql`SELECT ${COLS} FROM pages WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(ids)})`,
  );
  return rows;
}

export const placementOf = (
  p: Pick<PageRow, 'parent_id' | 'teamspace_id' | 'owner_user_id'>,
): PagePlacement => ({
  parentId: p.parent_id,
  teamspaceId: p.teamspace_id,
  ownerUserId: p.teamspace_id ? null : p.owner_user_id,
});

export function toTreeItemEvent(p: PageRow): TreeItemEvent {
  return {
    id: p.id,
    parentId: p.parent_id,
    teamspaceId: p.teamspace_id,
    title: p.title,
    icon: p.icon,
    kind: p.kind === 'database' ? 'database' : 'page',
    sortKey: p.sort_key,
    inherit: p.inherit,
    locked: !!p.locked_at,
  };
}
export const toTreeItem = (p: PageRow, hasChildren: boolean): TreeItem => ({
  ...toTreeItemEvent(p),
  hasChildren,
});

/** 트리에 보이는 페이지 조건 (row·인라인 DB·휴지통 제외) */
export const treeVisible = (alias: string): SQL =>
  sql.raw(`${alias}.deleted_at IS NULL AND ${alias}.kind <> 'row' AND NOT ${alias}.is_inline_db`);

/** 주어진 페이지들 중 내가 볼 수 있는 자식이 있는 것 (04 §8.3 hasChildren) */
export async function withVisibleChildren(
  db: DbOrTx,
  ws: string,
  ids: string[],
  vis: Visibility,
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { rows } = await db.execute<{ parent_id: string }>(sql`
    SELECT DISTINCT c.parent_id FROM pages c
     WHERE c.workspace_id = ${ws} AND c.parent_id = ANY(${uuidArray(ids)}) AND ${treeVisible('c')} AND ${visibleClause('c', vis)}`);
  return new Set(rows.map((r) => r.parent_id));
}

/** 같은 부모(또는 루트) 형제 조건 */
export function siblingsOf(p: PagePlacement): SQL {
  if (p.parentId) return sql`parent_id = ${p.parentId}`;
  if (p.teamspaceId) return sql`parent_id IS NULL AND teamspace_id = ${p.teamspaceId}`;
  return sql`parent_id IS NULL AND teamspace_id IS NULL AND owner_user_id = ${p.ownerUserId}`;
}

/**
 * 형제 사이 정렬 키 (ADR-11 fractional index). afterId 뒤 / beforeId 앞 / 기본은 맨 끝.
 * 기준 형제가 이 위치의 형제가 아니면 400
 */
export async function sortKeyFor(
  db: DbOrTx,
  ws: string,
  place: PagePlacement,
  pos: { afterId?: string | undefined; beforeId?: string | undefined },
  excludeId?: string,
): Promise<string> {
  const ex = excludeId ? sql`AND id <> ${excludeId}` : sql``;
  const keyOf = async (id: string) => {
    const { rows } = await db.execute<{ sort_key: string }>(sql`
      SELECT sort_key FROM pages WHERE workspace_id = ${ws} AND id = ${id} AND deleted_at IS NULL AND ${siblingsOf(place)} ${ex}`);
    if (!rows[0]) throw new DomainError('VALIDATION_FAILED', '기준 페이지가 같은 위치에 없습니다');
    return rows[0].sort_key;
  };
  const neighbour = async (key: string, dir: 'next' | 'prev') => {
    const { rows } = await db.execute<{ sort_key: string }>(sql`
      SELECT sort_key FROM pages WHERE workspace_id = ${ws} AND deleted_at IS NULL AND ${siblingsOf(place)} ${ex}
         AND sort_key COLLATE "C" ${dir === 'next' ? sql`>` : sql`<`} ${key}
       ORDER BY sort_key COLLATE "C" ${dir === 'next' ? sql`ASC` : sql`DESC`} LIMIT 1`);
    return rows[0]?.sort_key ?? null;
  };
  if (pos.afterId) {
    const a = await keyOf(pos.afterId);
    return generateKeyBetween(a, await neighbour(a, 'next'));
  }
  if (pos.beforeId) {
    const b = await keyOf(pos.beforeId);
    return generateKeyBetween(await neighbour(b, 'prev'), b);
  }
  const { rows } = await db.execute<{ sort_key: string }>(sql`
    SELECT sort_key FROM pages WHERE workspace_id = ${ws} AND deleted_at IS NULL AND ${siblingsOf(place)} ${ex}
     ORDER BY sort_key COLLATE "C" DESC LIMIT 1`);
  return generateKeyBetween(rows[0]?.sort_key ?? null, null);
}

/** 페이지와 그 하위 (휴지통 제외, 깊이 순) */
export async function subtree(
  db: DbOrTx,
  ws: string,
  rootId: string,
  opts: { forUpdate?: boolean; includeDeleted?: boolean } = {},
): Promise<PageRow[]> {
  const { rows } = await db.execute<PageRow>(sql`
    SELECT ${COLS} FROM pages
     WHERE workspace_id = ${ws} AND (id = ${rootId} OR ${rootId} = ANY(ancestor_ids))
       ${opts.includeDeleted ? sql`` : sql`AND deleted_at IS NULL`}
     ORDER BY depth, sort_key COLLATE "C" ${opts.forUpdate ? sql`FOR UPDATE` : sql``}`);
  return rows;
}

export async function countSubtree(
  db: DbOrTx,
  ws: string,
  rootId: string,
): Promise<{ count: number; maxDepth: number }> {
  const { rows } = await db.execute<{ n: number; d: number | null }>(sql`
    SELECT count(*)::int AS n, max(depth)::int AS d FROM pages
     WHERE workspace_id = ${ws} AND (id = ${rootId} OR ${rootId} = ANY(ancestor_ids)) AND deleted_at IS NULL`);
  return { count: rows[0]?.n ?? 0, maxDepth: rows[0]?.d ?? 0 };
}
