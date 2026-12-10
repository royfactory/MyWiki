import { PropertyConfig, ViewConfig, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { iso } from '../../common/db/time.js';
import { uuidArray } from '../../common/permission/permission.service.js';
export async function loadProperties(db, ws, dbId, opts = {}) {
    const { rows } = await db.execute(sql `
    SELECT id, database_id, name, type, config, sort_key, deleted_at, converting FROM db_properties
     WHERE workspace_id = ${ws} AND database_id = ${dbId} AND ${opts.deleted ? sql `deleted_at IS NOT NULL` : sql `deleted_at IS NULL`}
     ORDER BY sort_key COLLATE "C", id`);
    return rows.map((r) => ({ ...r, config: PropertyConfig.parse(r.config ?? {}) }));
}
export async function loadViews(db, ws, dbId) {
    const { rows } = await db.execute(sql `
    SELECT id, database_id, name, type, config, sort_key FROM db_views WHERE workspace_id = ${ws} AND database_id = ${dbId}
     ORDER BY sort_key COLLATE "C", id`);
    return rows;
}
export const propertyDto = (p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    config: p.config,
    sortKey: p.sort_key,
    converting: p.converting,
});
/** 저장된 보기 설정 (잘못된 값은 버리고 기본값) */
export function viewConfig(raw) {
    const r = ViewConfig.safeParse(raw ?? {});
    return r.success ? r.data : {};
}
export const viewDto = (v) => ({
    id: v.id,
    name: v.name,
    type: v.type,
    config: viewConfig(v.config),
    sortKey: v.sort_key,
});
/** 행 DTO (요청한 순서대로). 제목·생성·수정 속성은 pages에서 */
export async function loadRows(db, ws, dbId, rowIds, props) {
    if (!rowIds.length)
        return [];
    const { rows } = await db.execute(sql `
    SELECT id, title, icon, created_at, created_by, updated_at, updated_by FROM pages
     WHERE workspace_id = ${ws} AND database_id = ${dbId} AND id = ANY(${uuidArray(rowIds)})`);
    const { rows: vals } = await db.execute(sql `
    SELECT row_id, property_id, value FROM db_values WHERE workspace_id = ${ws} AND row_id = ANY(${uuidArray(rowIds)})`);
    const live = new Set(props.map((p) => p.id));
    const byRow = new Map();
    for (const v of vals) {
        if (!live.has(v.property_id))
            continue;
        const m = byRow.get(v.row_id) ?? {};
        m[v.property_id] = v.value;
        byRow.set(v.row_id, m);
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    return rowIds
        .map((id) => byId.get(id))
        .filter((r) => !!r)
        .map((r) => {
        const values = { ...(byRow.get(r.id) ?? {}) };
        for (const p of props) {
            if (p.type === 'title')
                values[p.id] = r.title;
            else if (p.type === 'created_time')
                values[p.id] = iso(r.created_at);
            else if (p.type === 'updated_time')
                values[p.id] = iso(r.updated_at);
            else if (p.type === 'created_by')
                values[p.id] = r.created_by;
            else if (p.type === 'updated_by')
                values[p.id] = r.updated_by;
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
export function peopleIn(rows, props) {
    const out = new Set();
    for (const r of rows) {
        if (r.createdBy)
            out.add(r.createdBy);
        if (r.updatedBy)
            out.add(r.updatedBy);
        for (const p of props)
            if (p.type === 'person')
                for (const id of r.values[p.id] ?? [])
                    out.add(id);
    }
    return [...out];
}
/** search_docs.db_text = 행의 글자 값 (SRCH-02 DB 텍스트, 행은 검색·멘션·백링크에 나온다) */
export async function refreshDbText(db, ws, rowIds) {
    if (!rowIds.length)
        return;
    await db.execute(sql `
    UPDATE search_docs s SET db_text = COALESCE((
      SELECT left(string_agg(v.v_text, E'\\n'), 200000) FROM db_values v JOIN db_properties p ON p.id = v.property_id AND p.deleted_at IS NULL
       WHERE v.row_id = s.page_id AND v.v_text IS NOT NULL), '')
     WHERE s.workspace_id = ${ws} AND s.page_id = ANY(${uuidArray(rowIds)})`);
}
//# sourceMappingURL=db.repo.js.map