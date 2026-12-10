import type { DbOrTx } from '@libro/db';
import type { DbPropertyDto } from '@libro/shared';
import {
  PropertyConfig,
  ViewConfig,
  type CellValue,
  type DbViewDto,
  type PageIcon,
  type RowDto,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso } from '../../common/db/time.js';
import { uuidArray } from '../../common/permission/permission.service.js';
import type { PropertyRow } from './values.js';

// 05 §3.8 DB 읽기 (첫 인자 workspaceId 규칙: ws를 먼저 받는다)

export type ViewRow = {
  id: string;
  database_id: string;
  name: string;
  type: 'table' | 'board';
  config: unknown;
  sort_key: string;
};

export async function loadProperties(
  db: DbOrTx,
  ws: string,
  dbId: string,
  opts: { deleted?: boolean } = {},
): Promise<PropertyRow[]> {
  const { rows } = await db.execute<PropertyRow>(sql`
    SELECT id, database_id, name, type, config, sort_key, deleted_at, converting FROM db_properties
     WHERE workspace_id = ${ws} AND database_id = ${dbId} AND ${opts.deleted ? sql`deleted_at IS NOT NULL` : sql`deleted_at IS NULL`}
     ORDER BY sort_key COLLATE "C", id`);
  return rows.map((r) => ({ ...r, config: PropertyConfig.parse(r.config ?? {}) }));
}

export async function loadViews(db: DbOrTx, ws: string, dbId: string): Promise<ViewRow[]> {
  const { rows } = await db.execute<ViewRow>(sql`
    SELECT id, database_id, name, type, config, sort_key FROM db_views WHERE workspace_id = ${ws} AND database_id = ${dbId}
     ORDER BY sort_key COLLATE "C", id`);
  return rows;
}

export const propertyDto = (p: PropertyRow): DbPropertyDto => ({
  id: p.id,
  name: p.name,
  type: p.type,
  config: p.config,
  sortKey: p.sort_key,
  converting: p.converting,
});

/** 저장된 보기 설정 (잘못된 값은 버리고 기본값) */
export function viewConfig(raw: unknown): ViewConfig {
  const r = ViewConfig.safeParse(raw ?? {});
  return r.success ? r.data : {};
}

export const viewDto = (v: ViewRow): DbViewDto => ({
  id: v.id,
  name: v.name,
  type: v.type,
  config: viewConfig(v.config),
  sortKey: v.sort_key,
});

type RowPageRow = {
  id: string;
  title: string;
  icon: PageIcon | null;
  created_at: Date | string;
  created_by: string | null;
  updated_at: Date | string;
  updated_by: string | null;
};

/** 행 DTO (요청한 순서대로). 제목·생성·수정 속성은 pages에서 */
export async function loadRows(
  db: DbOrTx,
  ws: string,
  dbId: string,
  rowIds: string[],
  props: PropertyRow[],
): Promise<RowDto[]> {
  if (!rowIds.length) return [];
  const { rows } = await db.execute<RowPageRow>(sql`
    SELECT id, title, icon, created_at, created_by, updated_at, updated_by FROM pages
     WHERE workspace_id = ${ws} AND database_id = ${dbId} AND id = ANY(${uuidArray(rowIds)})`);
  const { rows: vals } = await db.execute<{
    row_id: string;
    property_id: string;
    value: CellValue;
  }>(sql`
    SELECT row_id, property_id, value FROM db_values WHERE workspace_id = ${ws} AND row_id = ANY(${uuidArray(rowIds)})`);
  const live = new Set(props.map((p) => p.id));
  const byRow = new Map<string, Record<string, CellValue>>();
  for (const v of vals) {
    if (!live.has(v.property_id)) continue;
    const m = byRow.get(v.row_id) ?? {};
    m[v.property_id] = v.value;
    byRow.set(v.row_id, m);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rowIds
    .map((id) => byId.get(id))
    .filter((r): r is RowPageRow => !!r)
    .map((r) => {
      const values: Record<string, CellValue> = { ...(byRow.get(r.id) ?? {}) };
      for (const p of props) {
        if (p.type === 'title') values[p.id] = r.title;
        else if (p.type === 'created_time') values[p.id] = iso(r.created_at);
        else if (p.type === 'updated_time') values[p.id] = iso(r.updated_at);
        else if (p.type === 'created_by') values[p.id] = r.created_by;
        else if (p.type === 'updated_by') values[p.id] = r.updated_by;
      }
      return {
        id: r.id,
        title: r.title,
        icon: r.icon,
        values,
        createdAt: iso(r.created_at),
        createdBy: r.created_by,
        updatedAt: iso(r.updated_at),
        updatedBy: r.updated_by,
      };
    });
}

/** 행이 참조하는 사람 ID (UserRef 맵용) */
export function peopleIn(rows: RowDto[], props: PropertyRow[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.createdBy) out.add(r.createdBy);
    if (r.updatedBy) out.add(r.updatedBy);
    for (const p of props)
      if (p.type === 'person')
        for (const id of (r.values[p.id] as string[] | undefined) ?? []) out.add(id);
  }
  return [...out];
}

/** search_docs.db_text = 행의 글자 값 (SRCH-02 DB 텍스트, 행은 검색·멘션·백링크에 나온다) */
export async function refreshDbText(db: DbOrTx, ws: string, rowIds: string[]) {
  if (!rowIds.length) return;
  await db.execute(sql`
    UPDATE search_docs s SET db_text = COALESCE((
      SELECT left(string_agg(v.v_text, E'\\n'), 200000) FROM db_values v JOIN db_properties p ON p.id = v.property_id AND p.deleted_at IS NULL
       WHERE v.row_id = s.page_id AND v.v_text IS NOT NULL), '')
     WHERE s.workspace_id = ${ws} AND s.page_id = ANY(${uuidArray(rowIds)})`);
}
