import { Inject, Injectable } from '@nestjs/common';
import type { Database, DbOrTx } from '@libro/db';
import type { JSONContent } from '@libro/editor';
import {
  DB_LIMITS,
  DEFAULT_STATUS_OPTIONS,
  READONLY_PROPERTY_TYPES,
  RowTemplateDto,
  type CellValue,
  type ConvertPreviewResponse,
  type CreateDatabaseBody,
  type CreatePropertyBody,
  type CreateRowBody,
  type CreateRowTemplateBody,
  type CreateViewBody,
  type DatabaseDto,
  type DbPropertyType,
  type DeletedPropertyDto,
  type MoveRowBody,
  type PropertyConfig,
  type QueryDatabaseBody,
  type QueryDatabaseResponse,
  type RowDetailResponse,
  type RowDto,
  type UpdatePropertyBody,
  type UpdateRowTemplateBody,
  type UpdateViewBody,
  type ViewConfig,
} from '@libro/shared';
import { sql } from 'drizzle-orm';
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import { uuidv7 } from 'uuidv7';
import type { Actor } from '../../common/auth/context.js';
import { iso } from '../../common/db/time.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from '../../common/db/pg-error.js';
import { stripUnviewableFiles } from '../files/file-access.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, PROCESSOR } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { CollabCommandClient } from '../../collab/command-client.js';
import type { DocumentProcessor } from '../../collab/document-processor.js';
import { Publisher, type EventBuffer } from '../../realtime/publisher/publisher.js';
import {
  getPage,
  sortKeyFor,
  toTreeItem,
  toTreeItemEvent,
  type PageRow,
} from '../pages/page.repo.js';
import { buildDocument, insertPage } from '../pages/page.writer.js';
import { PagesService } from '../pages/pages.service.js';
import { instantiate, templateVars, todayIn } from '../templates/instantiate.js';
import { UserRefs } from '../users/user-refs.js';
import {
  loadProperties,
  loadRows,
  loadViews,
  peopleIn,
  propertyDto,
  refreshDbText,
  viewConfig,
  viewDto,
  type ViewRow,
} from './db.repo.js';
import { compileView } from './query-compiler.js';
import { convertValue, encodeValue, type EncodedValue, type PropertyRow } from './values.js';

type TemplateRow = {
  id: string;
  name: string;
  content_json: JSONContent;
  default_values: Record<string, unknown>;
  is_default: boolean;
  sort_key: string;
};

const nextKey = (last: string | null | undefined) => generateKeyBetween(last ?? null, null);
const optionId = () => uuidv7().replace(/-/g, '').slice(-12);

/** 속성 설정 정리: 타입에 맞는 키만, 옵션 ID가 없으면 만든다 (상태는 그룹 기본값) */
export function normalizeConfig(
  type: DbPropertyType,
  c: PropertyConfig | undefined,
): PropertyConfig {
  const cfg = c ?? {};
  switch (type) {
    case 'number':
      return { format: cfg.format ?? 'decimal' };
    case 'select':
    case 'multi_select':
      return {
        options: (cfg.options ?? []).map((o) => ({ id: o.id, name: o.name, color: o.color })),
      };
    case 'status': {
      const opts = cfg.options?.length
        ? cfg.options
        : DEFAULT_STATUS_OPTIONS.map((o) => ({
            id: optionId(),
            name: o.name,
            color: o.color,
            group: o.group,
          }));
      return {
        options: opts.map((o) => ({
          id: o.id,
          name: o.name,
          color: o.color,
          group: 'group' in o ? o.group : 'todo',
        })),
      };
    }
    case 'date':
      return { includeTime: cfg.includeTime ?? false, withEnd: cfg.withEnd ?? false };
    default:
      return {};
  }
}

function assertOptions(c: PropertyConfig) {
  const ids = (c.options ?? []).map((o) => o.id);
  if (new Set(ids).size !== ids.length)
    throw new DomainError('VALIDATION_FAILED', '옵션 ID가 겹칩니다');
  const names = (c.options ?? []).map((o) => o.name.toLowerCase());
  if (new Set(names).size !== names.length)
    throw new DomainError('VALIDATION_FAILED', '옵션 이름이 겹칩니다');
}

/** M4 DB-01~08, TPL-03 (04 §8.7) */
@Injectable()
export class DatabasesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(PermissionService) private readonly perms: PermissionService,
    @Inject(Publisher) private readonly publisher: Publisher,
    @Inject(UserRefs) private readonly users: UserRefs,
    @Inject(PagesService) private readonly pages: PagesService,
    @Inject(CollabCommandClient) private readonly collab: CollabCommandClient,
    @Inject(PROCESSOR) private readonly processor: DocumentProcessor,
  ) {}

  /** DB 페이지 (없거나 볼 수 없으면 404, 쓰기는 db.edit) */
  async page(
    a: Actor,
    id: string,
    action: 'page.read' | 'db.edit' | 'page.export' = 'page.read',
  ): Promise<PageRow> {
    const p = await getPage(this.db, a.workspaceId, id);
    if (!p || p.deleted_at || p.kind !== 'database') throw new DomainError('NOT_FOUND');
    await this.perms.assert(a, action, id);
    return p;
  }

  async dto(a: Actor, p: PageRow): Promise<DatabaseDto> {
    const ws = a.workspaceId;
    const [props, views] = await Promise.all([
      loadProperties(this.db, ws, p.id),
      loadViews(this.db, ws, p.id),
    ]);
    const { rows } = await this.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM pages WHERE workspace_id = ${ws} AND database_id = ${p.id} AND kind = 'row' AND deleted_at IS NULL`);
    return {
      id: p.id,
      title: p.title,
      icon: p.icon,
      isInline: p.is_inline_db,
      hostPageId: p.is_inline_db ? p.parent_id : null,
      properties: props.map(propertyDto),
      views: views.map(viewDto),
      rowCount: rows[0]?.n ?? 0,
      canEdit: (await this.perms.can(a, 'db.edit', p.id)).allowed,
    };
  }

  private emitSchema(ev: EventBuffer, ws: string, dbId: string, data: Record<string, unknown>) {
    ev.emit(ws, 'db.schema_changed', { kind: 'subscribers', pageIds: [dbId] }, { dbId, ...data });
  }

  // ── DB-01 생성 ──────────────────────────────────────────
  async create(a: Actor, body: CreateDatabaseBody) {
    const ws = a.workspaceId;
    let placement;
    let parent;
    if (body.inlineIn) {
      // 인라인 DB: 블록이 있는 페이지 아래 숨김 하위 (권한은 그 페이지를 상속)
      await this.perms.assert(a, 'page.edit', body.inlineIn);
      const host = (await getPage(this.db, ws, body.inlineIn))!;
      placement = {
        parentId: host.id,
        teamspaceId: host.teamspace_id,
        ownerUserId: host.owner_user_id,
      };
      parent = {
        id: host.id,
        ancestorIds: host.ancestor_ids,
        inheritPath: host.inherit_path,
        boundaryPageId: host.boundary_page_id,
      };
    } else {
      const t = await this.pages.resolveTarget(this.db, a, body as never);
      placement = t.placement;
      parent = t.parent;
    }
    const title = body.title ?? '';
    const titleProp = uuidv7();
    const statusProp = uuidv7();
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      const sortKey = await sortKeyFor(tx, ws, placement, {});
      const row = await insertPage(
        tx,
        ws,
        { placement, parent, sortKey, kind: 'database', title, icon: null, createdBy: a.userId },
        buildDocument(this.processor, null, title),
        this.processor.schemaVersion,
      );
      if (body.inlineIn)
        await tx.execute(
          sql`UPDATE pages SET is_inline_db = true WHERE workspace_id = ${ws} AND id = ${row.id}`,
        );
      await tx.execute(sql`
        INSERT INTO db_properties (id, database_id, workspace_id, name, type, sort_key)
        VALUES (${titleProp}, ${row.id}, ${ws}, '이름', 'title', ${nextKey(null)})`);
      const view = body.view ?? 'table';
      let config: ViewConfig = {};
      if (view === 'board') {
        const cfg = normalizeConfig('status', undefined);
        await tx.execute(sql`
          INSERT INTO db_properties (id, database_id, workspace_id, name, type, config, sort_key)
          VALUES (${statusProp}, ${row.id}, ${ws}, '상태', 'status', ${JSON.stringify(cfg)}::jsonb, ${nextKey(nextKey(null))})`);
        config = { boardGroupProp: statusProp };
      }
      await tx.execute(sql`
        INSERT INTO db_views (id, database_id, workspace_id, name, type, config, sort_key)
        VALUES (${uuidv7()}, ${row.id}, ${ws}, ${view === 'board' ? '보드' : '표'}, ${view}, ${JSON.stringify(config)}::jsonb, ${nextKey(null)})`);
      // 빈 행 3개
      let key: string | null = null;
      for (let i = 0; i < DB_LIMITS.initialRows; i++) {
        key = nextKey(key);
        await this.insertRow(tx, ws, (await getPage(tx, ws, row.id))!, {
          title: '',
          sortKey: key,
          createdBy: a.userId,
        });
      }
      const fresh = (await getPage(tx, ws, row.id))!;
      if (!body.inlineIn)
        ev.emit(
          ws,
          'page.created',
          { kind: 'pages', pageIds: [row.id] },
          { page: toTreeItemEvent(fresh) },
        );
      else this.emitSchema(ev, ws, row.id, { reload: true });
      return fresh;
    });
    return {
      database: await this.dto(a, result),
      treeItem: body.inlineIn ? null : toTreeItem(result, false),
      seq: events[0]!.seq,
    };
  }

  /** 행 페이지 하나 (본문은 템플릿 또는 빈 문서). 값은 따로 */
  private async insertRow(
    tx: DbOrTx,
    ws: string,
    dbPage: PageRow,
    r: {
      id?: string;
      title: string;
      sortKey: string;
      createdBy: string;
      content?: JSONContent | null;
    },
  ): Promise<PageRow> {
    return insertPage(
      tx,
      ws,
      {
        ...(r.id ? { id: r.id } : {}),
        placement: {
          parentId: dbPage.id,
          teamspaceId: dbPage.teamspace_id,
          ownerUserId: dbPage.owner_user_id,
        },
        parent: {
          id: dbPage.id,
          ancestorIds: dbPage.ancestor_ids,
          inheritPath: dbPage.inherit_path,
          boundaryPageId: dbPage.boundary_page_id,
        },
        sortKey: r.sortKey,
        kind: 'row',
        databaseId: dbPage.id,
        title: r.title,
        icon: null,
        createdBy: r.createdBy,
      },
      buildDocument(this.processor, r.content ?? null, r.title),
      this.processor.schemaVersion,
    );
  }

  // ── DB-02 속성 ──────────────────────────────────────────
  private async prop(
    a: Actor,
    dbId: string,
    pid: string,
    opts: { deleted?: boolean } = {},
  ): Promise<PropertyRow> {
    const ps = await loadProperties(this.db, a.workspaceId, dbId, opts);
    const p = ps.find((x) => x.id === pid.toLowerCase());
    if (!p) throw new DomainError('NOT_FOUND');
    return p;
  }

  async addProperty(a: Actor, dbId: string, body: CreatePropertyBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const props = await loadProperties(this.db, ws, dbId);
    if (props.length >= DB_LIMITS.propertiesMax)
      throw new DomainError('VALIDATION_FAILED', `속성은 ${DB_LIMITS.propertiesMax}개까지입니다`);
    const config = normalizeConfig(body.type, body.config);
    assertOptions(config);
    const sortKey = this.keyAfter(
      props.map((p) => p.sort_key),
      props,
      body.afterPropertyId,
    );
    const id = uuidv7();
    try {
      const { events } = await this.publisher.run(async (tx, ev) => {
        await tx.execute(sql`
          INSERT INTO db_properties (id, database_id, workspace_id, name, type, config, sort_key)
          VALUES (${id}, ${dbId}, ${ws}, ${body.name}, ${body.type}, ${JSON.stringify(config)}::jsonb, ${sortKey})`);
        const p = (await loadProperties(tx, ws, dbId)).find((x) => x.id === id)!;
        this.emitSchema(ev, ws, dbId, { properties: [propertyDto(p)] });
      });
      return { property: propertyDto(await this.prop(a, dbId, id)), seq: events[0]!.seq };
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
        throw new DomainError('CONFLICT', '같은 이름의 속성이 있습니다');
      throw err;
    }
  }

  /** afterId 뒤 (null = 맨 앞, undefined = 맨 끝) */
  private keyAfter(
    keys: string[],
    items: Array<{ id: string; sort_key: string }>,
    afterId: string | null | undefined,
    selfId?: string,
  ): string {
    const list = items.filter((i) => i.id !== selfId);
    if (afterId === undefined) return generateKeyBetween(list.at(-1)?.sort_key ?? null, null);
    if (afterId === null) return generateKeyBetween(null, list[0]?.sort_key ?? null);
    const i = list.findIndex((x) => x.id === afterId.toLowerCase());
    if (i < 0) throw new DomainError('VALIDATION_FAILED', '기준 항목이 없습니다');
    void keys;
    return generateKeyBetween(list[i]!.sort_key, list[i + 1]?.sort_key ?? null);
  }

  async updateProperty(a: Actor, dbId: string, pid: string, body: UpdatePropertyBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const p = await this.prop(a, dbId, pid);
    if (p.converting) throw new DomainError('CONFLICT', '타입을 바꾸는 중입니다');
    const config = body.config
      ? normalizeConfig(p.type, { ...p.config, ...body.config })
      : p.config;
    if (body.config) assertOptions(config);
    const props = await loadProperties(this.db, ws, dbId);
    const sortKey =
      body.afterPropertyId !== undefined
        ? this.keyAfter([], props, body.afterPropertyId, p.id)
        : p.sort_key;
    try {
      const { events } = await this.publisher.run(async (tx, ev) => {
        await tx.execute(sql`
          UPDATE db_properties SET name = ${body.name ?? p.name}, config = ${JSON.stringify(config)}::jsonb, sort_key = ${sortKey}
           WHERE id = ${p.id} AND workspace_id = ${ws}`);
        let reload = false;
        if (
          body.config &&
          (p.type === 'select' || p.type === 'status' || p.type === 'multi_select')
        ) {
          // 옵션 삭제·이름 변경을 값에 반영 (v_ids·v_text)
          const ids = (config.options ?? []).map((o) => o.id);
          const changed = await this.reencodeOptions(tx, ws, { ...p, config }, ids);
          reload = changed > 0;
        }
        const np = (await loadProperties(tx, ws, dbId)).find((x) => x.id === p.id)!;
        this.emitSchema(ev, ws, dbId, {
          properties: [propertyDto(np)],
          ...(reload ? { reload: true } : {}),
        });
      });
      return { property: propertyDto(await this.prop(a, dbId, p.id)), seq: events[0]!.seq };
    } catch (err) {
      if (pgErrorCode(err) === PG_UNIQUE_VIOLATION)
        throw new DomainError('CONFLICT', '같은 이름의 속성이 있습니다');
      throw err;
    }
  }

  /** 옵션이 바뀐 선택 속성의 값을 다시 쓴다 (지운 옵션은 빠진다). 바뀐 행 수 */
  private async reencodeOptions(
    tx: DbOrTx,
    ws: string,
    p: PropertyRow,
    liveIds: string[],
  ): Promise<number> {
    const { rows } = await tx.execute<{ row_id: string; value: CellValue }>(sql`
      SELECT row_id, value FROM db_values WHERE workspace_id = ${ws} AND property_id = ${p.id}`);
    let n = 0;
    const live = new Set(liveIds);
    for (const r of rows) {
      let v: CellValue = r.value;
      if (p.type === 'multi_select') {
        const kept = ((v as string[]) ?? []).filter((x) => live.has(x));
        v = kept.length ? kept : null;
      } else if (!live.has(v as string)) v = null;
      await this.writeValue(tx, ws, p, r.row_id, v, null, { keepTime: true });
      n++;
    }
    if (rows.length)
      await refreshDbText(
        tx,
        ws,
        rows.map((r) => r.row_id),
      );
    return n;
  }

  /** 값 쓰기 (null = 지움). LWW: 서버 시각 */
  private async writeValue(
    tx: DbOrTx,
    ws: string,
    p: PropertyRow,
    rowId: string,
    v: CellValue | undefined,
    actorId: string | null,
    opts: { keepTime?: boolean } = {},
  ) {
    const e: EncodedValue | null = v === undefined ? null : encodeValue(p, v);
    if (!e) {
      await tx.execute(
        sql`DELETE FROM db_values WHERE workspace_id = ${ws} AND row_id = ${rowId} AND property_id = ${p.id}`,
      );
      return null;
    }
    await tx.execute(sql`
      INSERT INTO db_values (row_id, property_id, database_id, workspace_id, value, v_text, v_num, v_date, v_date_end, v_bool, v_ids, updated_at, updated_by)
      VALUES (${rowId}, ${p.id}, ${p.database_id}, ${ws}, ${JSON.stringify(e.value)}::jsonb, ${e.v_text}, ${e.v_num}, ${e.v_date}::timestamptz,
              ${e.v_date_end}::timestamptz, ${e.v_bool}, ${e.v_ids ? `{${e.v_ids.map((x) => `"${x}"`).join(',')}}` : null}::text[], now(), ${actorId}::uuid)
      ON CONFLICT (row_id, property_id) DO UPDATE SET value = EXCLUDED.value, v_text = EXCLUDED.v_text, v_num = EXCLUDED.v_num,
        v_date = EXCLUDED.v_date, v_date_end = EXCLUDED.v_date_end, v_bool = EXCLUDED.v_bool, v_ids = EXCLUDED.v_ids,
        updated_at = ${opts.keepTime ? sql`db_values.updated_at` : sql`now()`}, updated_by = COALESCE(EXCLUDED.updated_by, db_values.updated_by)`);
    return e.value;
  }

  async deleteProperty(a: Actor, dbId: string, pid: string) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const p = await this.prop(a, dbId, pid);
    if (p.type === 'title')
      throw new DomainError('VALIDATION_FAILED', '제목 속성은 지울 수 없습니다');
    const { events } = await this.publisher.run(async (tx, ev) => {
      // 이름 UNIQUE는 살아 있는 속성끼리만 → 지운 속성 이름은 그대로 둔다
      await tx.execute(
        sql`UPDATE db_properties SET deleted_at = now() WHERE id = ${p.id} AND workspace_id = ${ws}`,
      );
      const { rows } = await tx.execute<{ row_id: string }>(
        sql`SELECT row_id FROM db_values WHERE workspace_id = ${ws} AND property_id = ${p.id}`,
      );
      await refreshDbText(
        tx,
        ws,
        rows.map((r) => r.row_id),
      );
      this.emitSchema(ev, ws, dbId, { deletedPropertyIds: [p.id] });
    });
    return { seq: events[0]!.seq };
  }

  async deletedProperties(a: Actor, dbId: string): Promise<DeletedPropertyDto[]> {
    await this.page(a, dbId, 'db.edit');
    const ps = await loadProperties(this.db, a.workspaceId, dbId, { deleted: true });
    const limit = Date.now() - DB_LIMITS.deletedPropertyDays * 86_400_000;
    return ps
      .filter((p) => new Date(p.deleted_at!).getTime() > limit)
      .map((p) => ({
        ...propertyDto(p),
        deletedAt: iso(p.deleted_at!),
        restorableUntil: new Date(
          new Date(p.deleted_at!).getTime() + DB_LIMITS.deletedPropertyDays * 86_400_000,
        ).toISOString(),
      }));
  }

  async restoreProperty(a: Actor, dbId: string, pid: string) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const p = await this.prop(a, dbId, pid, { deleted: true });
    if (Date.now() - new Date(p.deleted_at!).getTime() > DB_LIMITS.deletedPropertyDays * 86_400_000)
      throw new DomainError('NOT_FOUND');
    const live = await loadProperties(this.db, ws, dbId);
    if (live.length >= DB_LIMITS.propertiesMax)
      throw new DomainError('VALIDATION_FAILED', `속성은 ${DB_LIMITS.propertiesMax}개까지입니다`);
    const taken = new Set(live.map((x) => x.name.toLowerCase()));
    let name = p.name;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${p.name} (${i})`.slice(0, 100);
    const { events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(
        sql`UPDATE db_properties SET deleted_at = NULL, name = ${name} WHERE workspace_id = ${ws} AND id = ${p.id}`,
      );
      const { rows } = await tx.execute<{ row_id: string }>(
        sql`SELECT row_id FROM db_values WHERE workspace_id = ${ws} AND property_id = ${p.id}`,
      );
      await refreshDbText(
        tx,
        ws,
        rows.map((r) => r.row_id),
      );
      const np = (await loadProperties(tx, ws, dbId)).find((x) => x.id === p.id)!;
      this.emitSchema(ev, ws, dbId, { properties: [propertyDto(np)], reload: true });
    });
    return { property: propertyDto(await this.prop(a, dbId, p.id)), seq: events[0]!.seq };
  }

  /** DB-02 타입 변경 사전 안내: 바꾸면 비워질 행 수 */
  async convertPreview(
    a: Actor,
    dbId: string,
    pid: string,
    type: DbPropertyType,
    config?: PropertyConfig,
  ): Promise<ConvertPreviewResponse> {
    await this.page(a, dbId, 'db.edit');
    const p = await this.prop(a, dbId, pid);
    const to = { type, config: normalizeConfig(type, config ?? this.carryOptions(p, type)) };
    const { rows } = await this.db.execute<{ value: CellValue }>(
      sql`SELECT value FROM db_values WHERE workspace_id = ${a.workspaceId} AND property_id = ${p.id}`,
    );
    let kept = 0;
    for (const r of rows) if (this.convertable(p, to, r.value) !== null) kept++;
    return { total: rows.length, kept, cleared: rows.length - kept };
  }

  /** 선택 ↔ 다중 선택 ↔ 상태는 옵션을 가져간다 */
  carryOptions(p: PropertyRow, type: DbPropertyType): PropertyConfig | undefined {
    const choice = ['select', 'multi_select', 'status'];
    if (choice.includes(p.type) && choice.includes(type))
      return { options: p.config.options ?? [] };
    return undefined;
  }

  convertable(
    from: PropertyRow,
    to: { type: DbPropertyType; config: PropertyConfig },
    v: CellValue,
  ): CellValue {
    if ((READONLY_PROPERTY_TYPES as readonly string[]).includes(to.type)) return null;
    return convertValue(from, to, v);
  }

  /** 타입 변환 시작: 읽기 전용 표시 + worker 작업 */
  async startConvert(
    a: Actor,
    dbId: string,
    pid: string,
    type: DbPropertyType,
    config?: PropertyConfig,
  ) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const p = await this.prop(a, dbId, pid);
    if (p.type === 'title')
      throw new DomainError('VALIDATION_FAILED', '제목 속성의 타입은 바꿀 수 없습니다');
    if (p.converting) throw new DomainError('CONFLICT', '타입을 바꾸는 중입니다');
    const cfg = normalizeConfig(type, config ?? this.carryOptions(p, type));
    assertOptions(cfg);
    const jobId = uuidv7();
    await this.publisher.run(async (tx, ev) => {
      await tx.execute(
        sql`UPDATE db_properties SET converting = true WHERE workspace_id = ${ws} AND id = ${p.id}`,
      );
      await tx.execute(sql`
        INSERT INTO jobs (id, workspace_id, type, payload) VALUES (${jobId}, ${ws}, 'db.convert_property', ${JSON.stringify(
          {
            databaseId: dbId,
            propertyId: p.id,
            type,
            config: cfg,
            actorId: a.userId,
          },
        )}::jsonb)`);
      this.emitSchema(ev, ws, dbId, { properties: [{ ...propertyDto(p), converting: true }] });
    });
    await this.publisher.wakeWorker();
    return { jobId };
  }

  /** worker: 타입 변환 실행 (변환 가능한 값은 유지, 나머지는 비움) */
  async runConvert(
    ws: string,
    job: {
      databaseId: string;
      propertyId: string;
      type: DbPropertyType;
      config: PropertyConfig;
      actorId: string;
    },
  ) {
    const props = await loadProperties(this.db, ws, job.databaseId);
    const p = props.find((x) => x.id === job.propertyId);
    if (!p) return { converted: 0, cleared: 0 };
    const to: PropertyRow = { ...p, type: job.type, config: job.config };
    let converted = 0;
    let cleared = 0;
    await this.publisher.run(async (tx, ev) => {
      const { rows } = await tx.execute<{ row_id: string; value: CellValue }>(
        sql`SELECT row_id, value FROM db_values WHERE workspace_id = ${ws} AND property_id = ${p.id}`,
      );
      await tx.execute(
        sql`UPDATE db_properties SET type = ${job.type}, config = ${JSON.stringify(job.config)}::jsonb, converting = false WHERE workspace_id = ${ws} AND id = ${p.id}`,
      );
      for (const r of rows) {
        const nv = this.convertable(p, to, r.value);
        if (nv === null) cleared++;
        else converted++;
        await this.writeValue(tx, ws, to, r.row_id, nv, null, { keepTime: true });
      }
      await refreshDbText(
        tx,
        ws,
        rows.map((r) => r.row_id),
      );
      const np = (await loadProperties(tx, ws, job.databaseId)).find((x) => x.id === p.id)!;
      this.emitSchema(ev, ws, job.databaseId, { properties: [propertyDto(np)], reload: true });
    });
    return { converted, cleared };
  }

  // ── DB-05 보기 ──────────────────────────────────────────
  private async view(a: Actor, dbId: string, vid: string): Promise<ViewRow> {
    const v = (await loadViews(this.db, a.workspaceId, dbId)).find(
      (x) => x.id === vid.toLowerCase(),
    );
    if (!v) throw new DomainError('NOT_FOUND');
    return v;
  }

  /** 보기 설정이 이 DB 속성만 가리키는지 (컴파일해 본다) */
  private async assertViewConfig(
    a: Actor,
    dbId: string,
    type: 'table' | 'board',
    config: ViewConfig,
  ) {
    const props = await loadProperties(this.db, a.workspaceId, dbId);
    const map = new Map(props.map((p) => [p.id, p]));
    for (const id of [...(config.visibleProps ?? []), ...(config.cardProps ?? [])])
      if (!map.has(id.toLowerCase()))
        throw new DomainError('VALIDATION_FAILED', '보기 설정에 없는 속성이 있습니다');
    compileView(
      {
        workspaceId: a.workspaceId,
        databaseId: dbId,
        userId: a.userId,
        timezone: 'Asia/Seoul',
        props: map,
      },
      config,
      type,
      dbId,
    );
  }

  async createView(a: Actor, dbId: string, body: CreateViewBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const views = await loadViews(this.db, ws, dbId);
    if (views.length >= DB_LIMITS.viewsMax)
      throw new DomainError('VALIDATION_FAILED', `보기는 ${DB_LIMITS.viewsMax}개까지입니다`);
    let config: ViewConfig = body.config ?? {};
    if (body.duplicateOf)
      config = {
        ...viewConfig((await this.view(a, dbId, body.duplicateOf)).config),
        ...(body.config ?? {}),
      };
    await this.assertViewConfig(a, dbId, body.type, config);
    const id = uuidv7();
    const { events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(sql`
        INSERT INTO db_views (id, database_id, workspace_id, name, type, config, sort_key)
        VALUES (${id}, ${dbId}, ${ws}, ${body.name}, ${body.type}, ${JSON.stringify(config)}::jsonb, ${nextKey(views.at(-1)?.sort_key)})`);
      if (body.duplicateOf)
        await tx.execute(sql`
          INSERT INTO db_view_row_orders (view_id, row_id, group_key, sort_key)
          SELECT ${id}, row_id, group_key, sort_key FROM db_view_row_orders WHERE view_id = ${body.duplicateOf}`);
      const v = (await loadViews(tx, ws, dbId)).find((x) => x.id === id)!;
      this.emitSchema(ev, ws, dbId, { views: [viewDto(v)] });
    });
    return { view: viewDto(await this.view(a, dbId, id)), seq: events[0]!.seq };
  }

  async updateView(a: Actor, dbId: string, vid: string, body: UpdateViewBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const v = await this.view(a, dbId, vid);
    const type = body.type ?? v.type;
    const config = body.config ?? viewConfig(v.config);
    await this.assertViewConfig(a, dbId, type, config);
    const { events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(sql`
        UPDATE db_views SET name = ${body.name ?? v.name}, type = ${type}, config = ${JSON.stringify(config)}::jsonb WHERE workspace_id = ${ws} AND id = ${v.id}`);
      const nv = (await loadViews(tx, ws, dbId)).find((x) => x.id === v.id)!;
      this.emitSchema(ev, ws, dbId, { views: [viewDto(nv)] });
    });
    return { view: viewDto(await this.view(a, dbId, v.id)), seq: events[0]!.seq };
  }

  async deleteView(a: Actor, dbId: string, vid: string) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const v = await this.view(a, dbId, vid);
    if ((await loadViews(this.db, ws, dbId)).length <= 1)
      throw new DomainError('VALIDATION_FAILED', '마지막 보기는 지울 수 없습니다');
    const { events } = await this.publisher.run(async (tx, ev) => {
      await tx.execute(sql`DELETE FROM db_views WHERE workspace_id = ${ws} AND id = ${v.id}`);
      this.emitSchema(ev, ws, dbId, { deletedViewIds: [v.id] });
    });
    return { seq: events[0]!.seq };
  }

  async orderViews(a: Actor, dbId: string, viewIds: string[]) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const views = await loadViews(this.db, ws, dbId);
    const ids = viewIds.map((x) => x.toLowerCase());
    if (ids.length !== views.length || !views.every((v) => ids.includes(v.id)))
      throw new DomainError('VALIDATION_FAILED', '모든 보기를 한 번씩 넣어야 합니다');
    const { events } = await this.publisher.run(async (tx, ev) => {
      let key: string | null = null;
      for (const id of ids) {
        key = nextKey(key);
        await tx.execute(
          sql`UPDATE db_views SET sort_key = ${key} WHERE workspace_id = ${ws} AND id = ${id}`,
        );
      }
      this.emitSchema(ev, ws, dbId, { viewOrder: ids });
    });
    return { seq: events[0]!.seq };
  }

  // ── DB-03·05 조회 ───────────────────────────────────────
  async query(
    a: Actor,
    dbId: string,
    body: QueryDatabaseBody & { limit: number; withSummary: boolean },
  ): Promise<QueryDatabaseResponse> {
    const ws = a.workspaceId;
    await this.page(a, dbId);
    const v = await this.view(a, dbId, body.viewId);
    const props = await loadProperties(this.db, ws, dbId);
    const { rows: me } = await this.db.execute<{ timezone: string }>(
      sql`SELECT timezone FROM users WHERE id = ${a.userId}`,
    );
    // overrides: 이번 조회에만 (저장하지 않는다, DB-05)
    const config: ViewConfig = { ...viewConfig(v.config), ...(body.overrides ?? {}) };
    const c = compileView(
      {
        workspaceId: ws,
        databaseId: dbId,
        userId: a.userId,
        timezone: me[0]?.timezone ?? 'Asia/Seoul',
        props: new Map(props.map((p) => [p.id, p])),
      },
      config,
      v.type,
      v.id,
    );
    let offset = 0;
    if (body.cursor) {
      try {
        offset = Number(JSON.parse(Buffer.from(body.cursor, 'base64url').toString('utf8')).o);
      } catch {
        offset = NaN;
      }
      if (!Number.isInteger(offset) || offset < 0)
        throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
    }
    const base = sql`FROM pages r ${c.joins}
      WHERE r.workspace_id = ${ws} AND r.database_id = ${dbId} AND r.kind = 'row' AND r.deleted_at IS NULL AND ${c.where}`;
    const groupFilter =
      body.groupKey !== undefined && c.groupExpr
        ? body.groupKey === null
          ? sql` AND ${c.groupExpr} IS NULL`
          : sql` AND ${c.groupExpr} = ${body.groupKey}`
        : sql``;
    const { rows } = await this.db.execute<{ id: string; gk: string | null }>(sql`
      SELECT r.id, ${c.groupExpr ?? sql`NULL::text`} AS gk ${base}${groupFilter}
       ORDER BY ${c.orderBy} LIMIT ${body.limit + 1} OFFSET ${offset}`);
    const page = rows.slice(0, body.limit);
    const dtos = await loadRows(
      this.db,
      ws,
      dbId,
      page.map((r) => r.id),
      props,
    );
    const gk = new Map(page.map((r) => [r.id, r.gk]));
    const out: RowDto[] = dtos.map((d) =>
      c.groupExpr ? { ...d, groupKey: gk.get(d.id) ?? null } : d,
    );
    // 계산 행·전체 수 (첫 쪽에서만 정확한 값이 필요하지만 싸므로 요청하면 계산)
    let total = 0;
    const calcs: Record<string, number | null> = {};
    let groups: QueryDatabaseResponse['groups'] = null;
    if (body.withSummary || !body.cursor) {
      const sel = [
        sql`count(*)::int AS total`,
        ...c.calcs.map(([, e], i) => sql`(${e})::float8 AS ${sql.raw(`c${i}`)}`),
      ];
      const { rows: agg } = await this.db.execute<Record<string, number | null>>(
        sql`SELECT ${sql.join(sel, sql`, `)} ${base}${groupFilter}`,
      );
      total = Number(agg[0]?.total ?? 0);
      c.calcs.forEach(([pid], i) => {
        const x = agg[0]?.[`c${i}`];
        calcs[pid] = x === null || x === undefined ? null : Number(x);
      });
      if (c.groupExpr) {
        const { rows: g } = await this.db.execute<{ k: string | null; n: number }>(sql`
          SELECT ${c.groupExpr} AS k, count(*)::int AS n ${base} GROUP BY 1`);
        const order = (c.groupProp?.config.options ?? []).map((o) => o.id);
        groups = g
          .map((x) => ({ key: x.k, count: x.n }))
          .sort((x, y) => {
            const ix =
              x.key === null
                ? Infinity
                : order.indexOf(x.key) < 0
                  ? order.length
                  : order.indexOf(x.key);
            const iy =
              y.key === null
                ? Infinity
                : order.indexOf(y.key) < 0
                  ? order.length
                  : order.indexOf(y.key);
            return ix - iy || String(x.key).localeCompare(String(y.key));
          });
        // 옵션 속성은 행이 없는 옵션도 열로 보인다 (개수 0)
        for (const id of order)
          if (!groups.some((x) => x.key === id)) groups.push({ key: id, count: 0 });
        groups.sort((x, y) =>
          x.key === null
            ? 1
            : y.key === null
              ? -1
              : (order.indexOf(x.key) + 1 || 1e9) - (order.indexOf(y.key) + 1 || 1e9),
        );
      }
    }
    const refs = await this.users.load(ws, peopleIn(out, props));
    return {
      rows: out,
      nextCursor:
        rows.length > body.limit
          ? Buffer.from(JSON.stringify({ o: offset + body.limit })).toString('base64url')
          : null,
      total,
      groups,
      calcs,
      users: Object.fromEntries(refs),
    };
  }

  // ── DB-03·06 행 ─────────────────────────────────────────
  private async templateRow(
    ws: string,
    dbId: string,
    id: string | null | undefined,
  ): Promise<TemplateRow | null> {
    if (id === null) return null;
    const { rows } = await this.db.execute<TemplateRow>(sql`
      SELECT id, name, content_json, default_values, is_default, sort_key FROM db_row_templates
       WHERE workspace_id = ${ws} AND database_id = ${dbId} AND ${id ? sql`id = ${id}` : sql`is_default`}`);
    if (id && !rows[0]) throw new DomainError('NOT_FOUND');
    return rows[0] ?? null;
  }

  /** TPL-03 기본값: '$me' → [나], '$today' → 오늘 (사용자 시간대) */
  private async resolveDefaults(
    a: Actor,
    props: PropertyRow[],
    defaults: Record<string, unknown>,
  ): Promise<Record<string, CellValue>> {
    const { rows } = await this.db.execute<{ timezone: string }>(
      sql`SELECT timezone FROM users WHERE id = ${a.userId}`,
    );
    const today = todayIn(rows[0]?.timezone ?? 'Asia/Seoul');
    const out: Record<string, CellValue> = {};
    for (const [pid, v] of Object.entries(defaults)) {
      const p = props.find((x) => x.id === pid);
      if (!p) continue;
      if (v === '$me') out[pid] = p.type === 'person' ? [a.userId] : null;
      else if (v === '$today') out[pid] = p.type === 'date' ? { start: today } : null;
      else out[pid] = v as CellValue;
    }
    return out;
  }

  async createRow(a: Actor, dbId: string, body: CreateRowBody) {
    const ws = a.workspaceId;
    const dbPage = await this.page(a, dbId, 'db.edit');
    const props = await loadProperties(this.db, ws, dbId);
    await this.assertRowCapacity(ws, dbId, 1);
    const tpl = await this.templateRow(ws, dbId, body.templateId);
    const vars = tpl ? await templateVars(this.db, a) : null;
    const values = {
      ...(tpl ? await this.resolveDefaults(a, props, tpl.default_values) : {}),
      ...(body.values ?? {}),
    };
    const titleProp = props.find((p) => p.type === 'title');
    let title = body.title ?? '';
    if (titleProp && typeof values[titleProp.id] === 'string')
      title = values[titleProp.id] as string;
    if (titleProp) delete values[titleProp.id];
    const view = body.viewId ? await this.view(a, dbId, body.viewId) : null;
    const vc = view ? viewConfig(view.config) : {};
    const gprop = view
      ? props.find((p) => p.id === (view.type === 'board' ? vc.boardGroupProp : vc.groupBy))
      : undefined;
    if (gprop && body.groupKey !== undefined) values[gprop.id] = groupValue(gprop, body.groupKey);
    for (const [pid, v] of Object.entries(values)) {
      const p = props.find((x) => x.id === pid.toLowerCase());
      if (!p) throw new DomainError('VALIDATION_FAILED', '없는 속성입니다');
      if (p.converting || (READONLY_PROPERTY_TYPES as readonly string[]).includes(p.type))
        throw new DomainError('VALIDATION_FAILED', `'${p.name}'은(는) 바꿀 수 없습니다`);
      encodeValue(p, v);
    }
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      const placement = {
        parentId: dbId,
        teamspaceId: dbPage.teamspace_id,
        ownerUserId: dbPage.owner_user_id,
      };
      // QA3 DB-03: 표 보기(그룹 없음)의 위·아래 삽입은 행 순서(pages.sort_key)로 자리를 잡는다.
      // 보드·그룹 보기는 아래 placeInView(보기별 순서)가 자리를 정하고, 행 순서도 기준 행 옆으로 둔다.
      // 보기에 정렬이 걸려 있으면 정렬이 이긴다(같은 값끼리만 기준 행 옆) — 03 DB-03
      const sortKey = await sortKeyFor(tx, ws, placement, {
        afterId: body.afterRowId,
        beforeId: body.beforeRowId,
      });
      const row = await this.insertRow(tx, ws, dbPage, {
        ...(body.id ? { id: body.id.toLowerCase() } : {}),
        title,
        sortKey,
        createdBy: a.userId,
        // 보안 높음 1: 행 템플릿 본문의 파일은 행을 만드는 사람이 볼 수 있는 것만 (insertPage는 그대로 첨부한다)
        content:
          tpl && vars
            ? instantiate(
                await stripUnviewableFiles(this.db, this.perms, a, tpl.content_json),
                vars,
              )
            : null,
      });
      for (const [pid, v] of Object.entries(values))
        await this.writeValue(
          tx,
          ws,
          props.find((x) => x.id === pid.toLowerCase())!,
          row.id,
          v,
          a.userId,
        );
      await refreshDbText(tx, ws, [row.id]);
      if (view && (view.type === 'board' || gprop) && (body.afterRowId || body.beforeRowId))
        await this.placeInView(
          tx,
          view.id,
          row.id,
          body.groupKey ?? null,
          body.afterRowId ?? null,
          body.beforeRowId ?? null,
          { a, dbId, view, props },
        );
      const [dto] = await loadRows(tx, ws, dbId, [row.id], props);
      ev.emit(
        ws,
        'db.row_created',
        { kind: 'subscribers', pageIds: [dbId] },
        { dbId, rows: [dto!] },
      );
      return dto!;
    });
    return { row: result, seq: events[0]!.seq };
  }

  private async assertRowCapacity(ws: string, dbId: string, add: number) {
    const { rows } = await this.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM pages WHERE workspace_id = ${ws} AND database_id = ${dbId} AND kind = 'row' AND deleted_at IS NULL`);
    if ((rows[0]?.n ?? 0) + add > DB_LIMITS.rowsMax)
      throw new DomainError(
        'VALIDATION_FAILED',
        `행은 ${DB_LIMITS.rowsMax.toLocaleString()}개까지입니다`,
      );
  }

  /**
   * QA3 DB-04: 그룹(열) 안에 보기 순서 키가 없거나 다른 열 키가 남은 카드가 있으면, 지금 보이는 순서대로
   * 그 열 전체에 키를 먼저 채운다 (같은 트랜잭션). 키 없는 카드는 NULLS LAST라 옮긴 카드 하나만 키를 가지면
   * "아래로 옮기기"가 반영되지 않았다. 열마다 한 번만 일어난다
   */
  private async fillGroupOrder(
    tx: DbOrTx,
    ctx: { a: Actor; dbId: string; view: ViewRow; props: PropertyRow[] },
    groupKey: string | null,
    rowId: string,
  ) {
    const ws = ctx.a.workspaceId;
    const c = compileView(
      {
        workspaceId: ws,
        databaseId: ctx.dbId,
        userId: ctx.a.userId,
        timezone: 'Asia/Seoul',
        props: new Map(ctx.props.map((p) => [p.id, p])),
      },
      viewConfig(ctx.view.config),
      ctx.view.type,
      ctx.view.id,
    );
    const g = groupKey ?? '';
    const inGroup = c.groupExpr
      ? groupKey === null
        ? sql` AND ${c.groupExpr} IS NULL`
        : sql` AND ${c.groupExpr} = ${groupKey}`
      : sql``;
    const { rows } = await tx.execute<{ id: string; gk: string | null; sk: string | null }>(sql`
      SELECT r.id, o.group_key AS gk, o.sort_key AS sk FROM pages r ${c.joins}
       WHERE r.workspace_id = ${ws} AND r.database_id = ${ctx.dbId} AND r.kind = 'row' AND r.deleted_at IS NULL
         AND r.id <> ${rowId}${inGroup}
       ORDER BY ${c.orderBy}`);
    if (!rows.some((r) => r.sk === null || r.gk !== g)) return;
    const keys = generateNKeysBetween(null, null, rows.length);
    for (let i = 0; i < rows.length; i += 1000) {
      const part = rows.slice(i, i + 1000);
      await tx.execute(sql`
        INSERT INTO db_view_row_orders (view_id, row_id, group_key, sort_key)
        VALUES ${sql.join(
          part.map((r, j) => sql`(${ctx.view.id}::uuid, ${r.id}::uuid, ${g}, ${keys[i + j]!})`),
          sql`, `,
        )}
        ON CONFLICT (view_id, row_id) DO UPDATE SET group_key = EXCLUDED.group_key, sort_key = EXCLUDED.sort_key`);
    }
  }

  /** 보기별 수동 순서 (보드 카드·그룹 안 순서) */
  private async placeInView(
    tx: DbOrTx,
    viewId: string,
    rowId: string,
    groupKey: string | null,
    afterId: string | null,
    beforeId: string | null,
    ctx?: { a: Actor; dbId: string; view: ViewRow; props: PropertyRow[] },
  ) {
    if (ctx) await this.fillGroupOrder(tx, ctx, groupKey, rowId);
    const g = groupKey ?? '';
    const keyOf = async (id: string | null) => {
      if (!id) return null;
      const { rows } = await tx.execute<{ sort_key: string }>(
        sql`SELECT sort_key FROM db_view_row_orders WHERE view_id = ${viewId} AND row_id = ${id} AND group_key = ${g}`,
      );
      return rows[0]?.sort_key ?? null;
    };
    let lo = await keyOf(afterId);
    let hi = await keyOf(beforeId);
    if (afterId && lo && !beforeId) {
      const { rows } = await tx.execute<{ sort_key: string }>(sql`
        SELECT sort_key FROM db_view_row_orders WHERE view_id = ${viewId} AND group_key = ${g} AND row_id <> ${rowId}
           AND sort_key COLLATE "C" > ${lo} ORDER BY sort_key COLLATE "C" LIMIT 1`);
      hi = rows[0]?.sort_key ?? null;
    } else if (beforeId && hi && !afterId) {
      const { rows } = await tx.execute<{ sort_key: string }>(sql`
        SELECT sort_key FROM db_view_row_orders WHERE view_id = ${viewId} AND group_key = ${g} AND row_id <> ${rowId}
           AND sort_key COLLATE "C" < ${hi} ORDER BY sort_key COLLATE "C" DESC LIMIT 1`);
      lo = rows[0]?.sort_key ?? null;
    } else if (!afterId && !beforeId) {
      const { rows } = await tx.execute<{ sort_key: string }>(sql`
        SELECT max(sort_key COLLATE "C") AS sort_key FROM db_view_row_orders WHERE view_id = ${viewId} AND group_key = ${g} AND row_id <> ${rowId}`);
      lo = rows[0]?.sort_key ?? null;
    }
    if (lo && hi && lo >= hi) hi = null;
    const key = generateKeyBetween(lo, hi);
    await tx.execute(sql`
      INSERT INTO db_view_row_orders (view_id, row_id, group_key, sort_key) VALUES (${viewId}, ${rowId}, ${g}, ${key})
      ON CONFLICT (view_id, row_id) DO UPDATE SET group_key = EXCLUDED.group_key, sort_key = EXCLUDED.sort_key`);
    return key;
  }

  private async row(a: Actor, dbId: string, rowId: string): Promise<PageRow> {
    const r = await getPage(this.db, a.workspaceId, rowId);
    if (!r || r.deleted_at || r.kind !== 'row' || r.database_id !== dbId)
      throw new DomainError('NOT_FOUND');
    return r;
  }

  /** DB-07 셀 쓰기: LWW(서버가 받은 순서), 제목은 행 페이지 제목(collab Y.Text에도 반영) */
  async updateValues(a: Actor, dbId: string, rowId: string, values: Record<string, CellValue>) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const r = await this.row(a, dbId, rowId);
    const res = await this.applyValues(a, dbId, [r.id], values);
    const [row] = await loadRows(
      this.db,
      ws,
      dbId,
      [r.id],
      await loadProperties(this.db, ws, dbId),
    );
    return { row: row!, seq: res.seq };
  }

  private async applyValues(
    a: Actor,
    dbId: string,
    rowIds: string[],
    values: Record<string, CellValue>,
  ) {
    const ws = a.workspaceId;
    const props = await loadProperties(this.db, ws, dbId);
    const items: Array<[PropertyRow, CellValue]> = [];
    let title: string | undefined;
    for (const [pid, v] of Object.entries(values)) {
      const p = props.find((x) => x.id === pid.toLowerCase());
      if (!p) throw new DomainError('VALIDATION_FAILED', '없는 속성입니다');
      if (p.converting) throw new DomainError('CONFLICT', `'${p.name}' 타입을 바꾸는 중입니다`);
      if ((READONLY_PROPERTY_TYPES as readonly string[]).includes(p.type))
        throw new DomainError('VALIDATION_FAILED', `'${p.name}'은(는) 바꿀 수 없습니다`);
      if (p.type === 'title') {
        const t = encodeValue(p, v);
        title = (t?.value as string | undefined) ?? '';
        continue;
      }
      encodeValue(p, v); // 쓰기 전에 모두 검증
      items.push([p, v]);
    }
    const changes: Record<string, CellValue> = {};
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      for (const rid of rowIds)
        for (const [p, v] of items)
          changes[p.id] = (await this.writeValue(tx, ws, p, rid, v, a.userId)) ?? null;
      if (title !== undefined) {
        const tp = props.find((p) => p.type === 'title')!;
        changes[tp.id] = title;
        await tx.execute(
          sql`UPDATE pages SET title = ${title} WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(rowIds)})`,
        );
        await tx.execute(
          sql`UPDATE search_docs SET title = ${title} WHERE workspace_id = ${ws} AND page_id = ANY(${uuidArray(rowIds)})`,
        );
      }
      const { rows: t } = await tx.execute<{ now: Date | string }>(sql`
        UPDATE pages SET updated_at = now(), updated_by = ${a.userId} WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(rowIds)}) RETURNING now() AS now`);
      if (items.length) await refreshDbText(tx, ws, rowIds);
      ev.emit(
        ws,
        'db.row_updated',
        { kind: 'subscribers', pageIds: [dbId] },
        {
          dbId,
          rowIds,
          changes,
          updatedAt: iso(t[0]?.now ?? new Date()),
          updatedBy: a.userId,
        },
      );
      if (title !== undefined)
        for (const rid of rowIds)
          ev.emit(
            ws,
            'page.updated',
            { kind: 'pages', pageIds: [rid] },
            { pageId: rid, changes: { title } },
          );
      return null;
    });
    void result;
    // 제목: 공동 편집 문서(Y.Text)도 같은 값으로 (collab이 저장하면 같은 제목이라 다시 바뀌지 않는다)
    if (title !== undefined)
      for (const rid of rowIds)
        await this.collab
          .send(rid, {
            type: 'set_title',
            payload: { title },
            actorId: a.userId,
            reason: 'db_cell',
          })
          .catch(() => undefined);
    return { seq: events[0]!.seq };
  }

  /** DB-03 다중 선택 후 삭제(휴지통)·속성 일괄 변경 */
  async bulk(
    a: Actor,
    dbId: string,
    rowIds: string[],
    action: 'delete' | 'update',
    values?: Record<string, CellValue>,
  ) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const ids = [...new Set(rowIds.map((x) => x.toLowerCase()))];
    const { rows } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM pages WHERE workspace_id = ${ws} AND database_id = ${dbId} AND kind = 'row' AND deleted_at IS NULL AND id = ANY(${uuidArray(ids)})`);
    const live = rows.map((r) => r.id);
    if (!live.length) return { count: 0, seq: null };
    if (action === 'update') {
      const r = await this.applyValues(a, dbId, live, values ?? {});
      return { count: live.length, seq: r.seq };
    }
    const { events } = await this.publisher.run(async (tx, ev) => {
      for (const id of live) {
        const p = (await getPage(tx, ws, id))!;
        const batch = uuidv7();
        await tx.execute(sql`
          UPDATE pages SET deleted_at = now(), deleted_by = ${a.userId}, trash_batch_id = ${batch},
                 trash_origin = CASE WHEN id = ${id} THEN ${JSON.stringify({ parentId: p.parent_id, teamspaceId: p.teamspace_id, sortKey: p.sort_key })}::jsonb END
           WHERE workspace_id = ${ws} AND (id = ${id} OR (${id} = ANY(ancestor_ids) AND deleted_at IS NULL))`);
      }
      await tx.execute(
        sql`UPDATE search_docs SET deleted = true WHERE workspace_id = ${ws} AND page_id = ANY(${uuidArray(live)})`,
      );
      ev.emit(
        ws,
        'db.rows_deleted',
        { kind: 'subscribers', pageIds: [dbId] },
        { dbId, rowIds: live },
      );
    });
    await this.perms.changed(ws, { pageIds: live });
    return { count: live.length, seq: events[0]!.seq };
  }

  /** DB-04 보드 카드 이동: 그룹 값 + 보기 순서를 한 번에 */
  async moveRow(a: Actor, dbId: string, viewId: string, body: MoveRowBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const v = await this.view(a, dbId, viewId);
    const r = await this.row(a, dbId, body.rowId);
    const props = await loadProperties(this.db, ws, dbId);
    const vc = viewConfig(v.config);
    const gid = v.type === 'board' ? vc.boardGroupProp : vc.groupBy;
    const gp = gid ? props.find((p) => p.id === gid) : undefined;
    const changes: Record<string, CellValue> = {};
    let newValue: CellValue | undefined;
    if (gp && body.groupKey !== undefined) {
      if (gp.converting || (READONLY_PROPERTY_TYPES as readonly string[]).includes(gp.type))
        throw new DomainError('VALIDATION_FAILED', `'${gp.name}'은(는) 바꿀 수 없습니다`);
      newValue = groupValue(gp, body.groupKey);
      encodeValue(gp, newValue);
    }
    const { result, events } = await this.publisher.run(async (tx, ev) => {
      if (gp && newValue !== undefined) {
        changes[gp.id] = (await this.writeValue(tx, ws, gp, r.id, newValue, a.userId)) ?? null;
        await tx.execute(
          sql`UPDATE pages SET updated_at = now(), updated_by = ${a.userId} WHERE workspace_id = ${ws} AND id = ${r.id}`,
        );
        await refreshDbText(tx, ws, [r.id]);
      }
      const key = await this.placeInView(
        tx,
        v.id,
        r.id,
        body.groupKey ?? null,
        body.afterRowId ?? null,
        body.beforeRowId ?? null,
        { a, dbId, view: v, props },
      );
      ev.emit(
        ws,
        'db.row_updated',
        { kind: 'subscribers', pageIds: [dbId] },
        {
          dbId,
          rowIds: [r.id],
          changes,
          updatedAt: new Date().toISOString(),
          updatedBy: a.userId,
          order: { viewId: v.id, rowId: r.id, groupKey: body.groupKey ?? null, sortKey: key },
        },
      );
      return key;
    });
    void result;
    const [row] = await loadRows(this.db, ws, dbId, [r.id], props);
    return { row: row!, seq: events[0]!.seq };
  }

  /** 행 하나 (M4 웹: 행 열기·새로 고침). 휴지통 행·다른 DB의 행은 404 */
  async getRow(a: Actor, dbId: string, rowId: string): Promise<RowDetailResponse> {
    const ws = a.workspaceId;
    await this.page(a, dbId);
    const r = await getPage(this.db, ws, rowId);
    if (!r || r.deleted_at || r.kind !== 'row' || r.database_id !== dbId)
      throw new DomainError('NOT_FOUND');
    const props = await loadProperties(this.db, ws, dbId);
    const [row] = await loadRows(this.db, ws, dbId, [rowId], props);
    if (!row) throw new DomainError('NOT_FOUND');
    const refs = await this.users.load(ws, peopleIn([row], props));
    return { row, users: Object.fromEntries(refs) };
  }

  // ── TPL-03 행 템플릿 ────────────────────────────────────
  private templateDto(t: TemplateRow) {
    return RowTemplateDto.parse({
      id: t.id,
      name: t.name,
      contentJson: t.content_json ?? { type: 'doc', content: [] },
      defaultValues: t.default_values ?? {},
      isDefault: t.is_default,
      sortKey: t.sort_key,
    });
  }

  async templates(a: Actor, dbId: string) {
    await this.page(a, dbId);
    const { rows } = await this.db.execute<TemplateRow>(sql`
      SELECT id, name, content_json, default_values, is_default, sort_key FROM db_row_templates
       WHERE workspace_id = ${a.workspaceId} AND database_id = ${dbId} ORDER BY sort_key COLLATE "C", id`);
    return rows.map((t) => this.templateDto(t));
  }

  private async assertDefaults(a: Actor, dbId: string, defaults: Record<string, unknown>) {
    const props = await loadProperties(this.db, a.workspaceId, dbId);
    for (const [pid, v] of Object.entries(defaults)) {
      const p = props.find((x) => x.id === pid.toLowerCase());
      if (!p) throw new DomainError('VALIDATION_FAILED', '없는 속성입니다');
      if (v === '$me' ? p.type !== 'person' : v === '$today' ? p.type !== 'date' : false)
        throw new DomainError('VALIDATION_FAILED', `'${p.name}'에 쓸 수 없는 기본값입니다`);
      if (v !== '$me' && v !== '$today') encodeValue(p, v);
    }
  }

  async createTemplate(a: Actor, dbId: string, body: CreateRowTemplateBody) {
    const ws = a.workspaceId;
    await this.page(a, dbId, 'db.edit');
    const list = await this.templates(a, dbId);
    if (list.length >= DB_LIMITS.rowTemplatesMax)
      throw new DomainError('VALIDATION_FAILED', '행 템플릿이 너무 많습니다');
    await this.assertDefaults(a, dbId, body.defaultValues ?? {});
    const id = uuidv7();
    const content = body.contentJson
      ? buildDocument(this.processor, body.contentJson as JSONContent, '').processed.contentJson
      : { type: 'doc', content: [] };
    await this.db.transaction(async (tx) => {
      if (body.isDefault)
        await tx.execute(
          sql`UPDATE db_row_templates SET is_default = false WHERE workspace_id = ${ws} AND database_id = ${dbId}`,
        );
      await tx.execute(sql`
        INSERT INTO db_row_templates (id, database_id, workspace_id, name, content_json, default_values, is_default, sort_key)
        VALUES (${id}, ${dbId}, ${ws}, ${body.name}, ${JSON.stringify(content)}::jsonb, ${JSON.stringify(body.defaultValues ?? {})}::jsonb,
                ${!!body.isDefault}, ${nextKey(list.at(-1)?.sortKey)})`);
    });
    return (await this.templates(a, dbId)).find((t) => t.id === id)!;
  }

  async updateTemplate(a: Actor, dbId: string, tid: string, body: UpdateRowTemplateBody) {
    await this.page(a, dbId, 'db.edit');
    const cur = (await this.templates(a, dbId)).find((t) => t.id === tid.toLowerCase());
    if (!cur) throw new DomainError('NOT_FOUND');
    if (body.defaultValues) await this.assertDefaults(a, dbId, body.defaultValues);
    const content = body.contentJson
      ? buildDocument(this.processor, body.contentJson as JSONContent, '').processed.contentJson
      : cur.contentJson;
    await this.db.transaction(async (tx) => {
      if (body.isDefault)
        await tx.execute(
          sql`UPDATE db_row_templates SET is_default = false WHERE workspace_id = ${a.workspaceId} AND database_id = ${dbId}`,
        );
      await tx.execute(sql`
        UPDATE db_row_templates SET name = ${body.name ?? cur.name}, content_json = ${JSON.stringify(content)}::jsonb,
               default_values = ${JSON.stringify(body.defaultValues ?? cur.defaultValues)}::jsonb, is_default = ${body.isDefault ?? cur.isDefault}
         WHERE workspace_id = ${a.workspaceId} AND id = ${cur.id}`);
    });
    return (await this.templates(a, dbId)).find((t) => t.id === cur.id)!;
  }

  async deleteTemplate(a: Actor, dbId: string, tid: string) {
    await this.page(a, dbId, 'db.edit');
    const { rows } = await this.db.execute(
      sql`DELETE FROM db_row_templates WHERE workspace_id = ${a.workspaceId} AND database_id = ${dbId} AND id = ${tid} RETURNING id`,
    );
    if (!rows.length) throw new DomainError('NOT_FOUND');
  }
}

/** 그룹 키 → 그 그룹 속성의 값 (null = 값 없음) */
export function groupValue(p: PropertyRow, key: string | null): CellValue {
  if (key === null) return null;
  if (p.type === 'person' || p.type === 'multi_select') return [key];
  if (p.type === 'checkbox') return key === 'true';
  return key;
}
