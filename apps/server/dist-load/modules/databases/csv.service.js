var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { Inject, Injectable } from '@nestjs/common';
import { DB_LIMITS, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { generateKeyBetween } from 'fractional-indexing';
import { uuidv7 } from 'uuidv7';
import { audit } from '../../common/audit.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { CONNECTIONS, DB, PROCESSOR, STORAGE } from '../../common/infra/tokens.js';
import { PermissionService } from '../../common/permission/permission.service.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { getPage, sortKeyFor, toTreeItemEvent } from '../pages/page.repo.js';
import { buildDocument, insertPage } from '../pages/page.writer.js';
import { PagesService } from '../pages/pages.service.js';
import { UserRefs } from '../users/user-refs.js';
import { bulkInsertRows } from './bulk.js';
import { cellFromText, formatCsv, guessType, optionsFrom, parseCsv } from './csv.js';
import { DatabasesService, normalizeConfig } from './databases.service.js';
import { loadProperties, loadRows, loadViews, viewConfig } from './db.repo.js';
import { compileView } from './query-compiler.js';
import { textOfValue } from './values.js';
const UPLOAD_TTL_SEC = 3600;
const uploadKey = (id) => `csv:upload:${id}`;
/** 백그라운드로 넘긴 업로드 (API가 1회 소비한 뒤 worker만 읽는다) */
const jobUploadKey = (id) => `csv:upload-job:${id}`;
/** DB-08 CSV 가져오기·내보내기 */
let CsvService = class CsvService {
    db;
    perms;
    publisher;
    pages;
    dbs;
    users;
    storage;
    conn;
    processor;
    constructor(db, perms, publisher, pages, dbs, users, storage, conn, processor) {
        this.db = db;
        this.perms = perms;
        this.publisher = publisher;
        this.pages = pages;
        this.dbs = dbs;
        this.users = users;
        this.storage = storage;
        this.conn = conn;
        this.processor = processor;
    }
    /** 올리기 + 미리 보기 (첫 줄 = 속성 이름, 앞 200행으로 타입 추정) */
    async upload(a, body) {
        if (!Buffer.isBuffer(body) || !body.length)
            throw new DomainError('VALIDATION_FAILED', 'CSV 본문이 없습니다');
        const rows = parseCsv(new TextDecoder('utf-8').decode(body));
        if (!rows.length)
            throw new DomainError('VALIDATION_FAILED', '빈 CSV입니다');
        if (rows[0].length > DB_LIMITS.propertiesMax)
            throw new DomainError('VALIDATION_FAILED', `열은 ${DB_LIMITS.propertiesMax}개까지입니다`);
        if (rows.length - 1 > DB_LIMITS.rowsMax)
            throw new DomainError('VALIDATION_FAILED', `행은 ${DB_LIMITS.rowsMax}개까지입니다`);
        const id = uuidv7();
        const key = `imports/${a.workspaceId}/${id}.csv`;
        await this.storage.put(key, body, 'text/csv');
        const u = { userId: a.userId, workspaceId: a.workspaceId, key };
        await this.conn.redis.set(uploadKey(id), JSON.stringify(u), 'EX', UPLOAD_TTL_SEC);
        const header = rows[0];
        const sample = rows.slice(1, 201);
        return {
            uploadId: id,
            rowCount: rows.length - 1,
            columns: header.map((name, index) => {
                const vals = sample.map((r) => r[index] ?? '');
                return {
                    index,
                    name: (name.trim() || `열 ${index + 1}`).slice(0, 100),
                    type: guessType(vals),
                    samples: vals.filter(Boolean).slice(0, 5),
                };
            }),
        };
    }
    /** 올린 사람만. inWorker면 API가 넘긴 키를 읽는다 */
    async rowsOf(a, uploadId, inWorker = false) {
        const raw = await this.conn.redis.get((inWorker ? jobUploadKey : uploadKey)(uploadId));
        const u = raw ? JSON.parse(raw) : null;
        if (!u || u.userId !== a.userId || u.workspaceId !== a.workspaceId)
            throw new DomainError('NOT_FOUND');
        const buf = await this.storage.get(u.key, { maxBytes: DB_LIMITS.csvMaxBytes });
        return parseCsv(new TextDecoder('utf-8').decode(buf));
    }
    /**
     * M3·M4 보안 중간 4: uploadId는 1회용. 쓰기 직전에 지운다(동시에 두 번 쓰면 한쪽만 성공).
     * 백그라운드로 넘길 때는 worker 전용 키로 옮긴다(RENAME, 원래 키는 사라진다)
     */
    async consume(uploadId, toJob = false) {
        if (toJob) {
            try {
                await this.conn.redis.rename(uploadKey(uploadId), jobUploadKey(uploadId));
            }
            catch {
                throw new DomainError('NOT_FOUND');
            }
            return;
        }
        const n = await this.conn.redis.del(uploadKey(uploadId));
        if (n !== 1)
            throw new DomainError('NOT_FOUND');
    }
    async auditCsv(a, action, dbId, data) {
        await audit(this.db, {
            workspaceId: a.workspaceId,
            actorId: a.userId,
            action,
            targetType: 'page',
            targetId: dbId,
            data,
        });
    }
    async enqueue(a, payload) {
        await this.consume(String(payload.body.uploadId), true);
        const jobId = uuidv7();
        await this.db.execute(sql `
      INSERT INTO jobs (id, workspace_id, type, payload) VALUES (${jobId}, ${a.workspaceId}, 'db.import_csv', ${JSON.stringify({
            ...payload,
            actorId: a.userId,
        })}::jsonb)`);
        await this.publisher.wakeWorker();
        return { mode: 'job', jobId };
    }
    /** 새 DB로 가져오기 (1만 행 넘으면 worker) */
    async importNew(a, body, opts = {}) {
        const n = [body.parentId, body.teamspaceId, body.private].filter((x) => x !== undefined).length;
        if (n !== 1)
            throw new DomainError('VALIDATION_FAILED', 'parentId, teamspaceId, private 중 하나만 지정합니다');
        const target = await this.pages.resolveTarget(this.db, a, body);
        const rows = await this.rowsOf(a, body.uploadId, !!opts.inWorker);
        const header = rows[0] ?? [];
        if (body.titleIndex >= header.length)
            throw new DomainError('VALIDATION_FAILED', '제목 열이 없습니다');
        const data = rows.slice(1);
        if (!opts.inWorker && data.length > DB_LIMITS.csvSyncRowsMax)
            return this.enqueue(a, { mode: 'new', body });
        // worker는 재시도할 수 있게 끝난 뒤 지운다
        if (!opts.inWorker)
            await this.consume(body.uploadId);
        const ws = a.workspaceId;
        const cols = body.columns.filter((c) => c.index !== body.titleIndex && c.index < header.length);
        const names = new Set();
        const titleName = (header[body.titleIndex]?.trim() || '이름').slice(0, 100);
        names.add(titleName.toLowerCase());
        for (const c of cols) {
            if (names.has(c.name.toLowerCase()))
                throw new DomainError('VALIDATION_FAILED', `속성 이름 '${c.name}'이(가) 겹칩니다`);
            names.add(c.name.toLowerCase());
        }
        const title = body.title ?? '가져온 데이터베이스';
        const { result } = await this.publisher.run(async (tx, ev) => {
            const sortKey = await sortKeyFor(tx, ws, target.placement, {});
            const page = await insertPage(tx, ws, {
                placement: target.placement,
                parent: target.parent,
                sortKey,
                kind: 'database',
                title,
                icon: null,
                createdBy: a.userId,
            }, buildDocument(this.processor, null, title), this.processor.schemaVersion);
            let key = null;
            const props = [];
            const add = async (name, type, config) => {
                key = generateKeyBetween(key, null);
                const id = uuidv7();
                await tx.execute(sql `
          INSERT INTO db_properties (id, database_id, workspace_id, name, type, config, sort_key)
          VALUES (${id}, ${page.id}, ${ws}, ${name}, ${type}, ${JSON.stringify(config)}::jsonb, ${key})`);
                const p = {
                    id,
                    database_id: page.id,
                    name,
                    type,
                    config,
                    sort_key: key,
                    deleted_at: null,
                    converting: false,
                };
                props.push(p);
                return p;
            };
            await add(titleName, 'title', {});
            const byIndex = new Map();
            for (const c of cols) {
                const vals = data.map((r) => r[c.index] ?? '');
                let config;
                if (c.type === 'select' || c.type === 'multi_select' || c.type === 'status') {
                    const opts = optionsFrom(vals, c.type === 'multi_select');
                    config = normalizeConfig(c.type, {
                        options: c.type === 'status' ? opts.map((o) => ({ ...o, group: 'todo' })) : opts,
                    });
                }
                else
                    config = normalizeConfig(c.type, undefined);
                byIndex.set(c.index, await add(c.name, c.type, config));
            }
            const viewCfg = { visibleProps: props.map((p) => p.id) };
            await tx.execute(sql `
        INSERT INTO db_views (id, database_id, workspace_id, name, type, config, sort_key)
        VALUES (${uuidv7()}, ${page.id}, ${ws}, '표', 'table', ${JSON.stringify(viewCfg)}::jsonb, ${generateKeyBetween(null, null)})`);
            const dbPage = (await getPage(tx, ws, page.id));
            await bulkInsertRows(tx, ws, dbPage, this.processor, data.map((r) => ({
                title: (r[body.titleIndex] ?? '').slice(0, 200),
                values: [...byIndex].map(([i, p]) => [p, cellFromText(p, r[i] ?? '')]),
            })), a.userId);
            ev.emit(ws, 'page.created', { kind: 'pages', pageIds: [page.id] }, { page: toTreeItemEvent(dbPage) });
            return page.id;
        });
        if (opts.inWorker)
            await this.conn.redis.del(jobUploadKey(body.uploadId));
        await this.auditCsv(a, 'db.csv_imported', result, { mode: 'new', rows: data.length });
        return { mode: 'done', databaseId: result, rows: data.length };
    }
    /** 기존 DB에 행 추가 (열 매핑). 없는 선택 옵션은 만든다 */
    async append(a, dbId, body, opts = {}) {
        const ws = a.workspaceId;
        const dbPage = await this.dbs.page(a, dbId, 'db.edit');
        const rows = await this.rowsOf(a, body.uploadId, !!opts.inWorker);
        const data = rows.slice(1);
        const { rows: cnt } = await this.db.execute(sql `
      SELECT count(*)::int AS n FROM pages WHERE workspace_id = ${ws} AND database_id = ${dbId} AND kind = 'row' AND deleted_at IS NULL`);
        if ((cnt[0]?.n ?? 0) + data.length > DB_LIMITS.rowsMax)
            throw new DomainError('VALIDATION_FAILED', `행은 ${DB_LIMITS.rowsMax}개까지입니다`);
        if (!opts.inWorker && data.length > DB_LIMITS.csvSyncRowsMax)
            return this.enqueue(a, { mode: 'append', databaseId: dbId, body });
        // worker는 재시도할 수 있게 끝난 뒤 지운다
        if (!opts.inWorker)
            await this.consume(body.uploadId);
        const props = await loadProperties(this.db, ws, dbId);
        const map = [];
        for (const m of body.mapping) {
            if (!m.propertyId)
                continue;
            const p = props.find((x) => x.id === m.propertyId.toLowerCase());
            if (!p ||
                p.converting ||
                ['created_time', 'created_by', 'updated_time', 'updated_by'].includes(p.type))
                throw new DomainError('VALIDATION_FAILED', '쓸 수 없는 속성이 있습니다');
            map.push([m.index, p]);
        }
        const titleIdx = map.find(([, p]) => p.type === 'title')?.[0];
        await this.publisher.run(async (tx, ev) => {
            // 없는 옵션 추가
            for (const [i, p] of map) {
                if (p.type !== 'select' && p.type !== 'multi_select' && p.type !== 'status')
                    continue;
                const have = new Set((p.config.options ?? []).map((o) => o.name));
                const extra = optionsFrom(data.map((r) => r[i] ?? ''), p.type === 'multi_select').filter((o) => !have.has(o.name));
                if (!extra.length)
                    continue;
                p.config = {
                    ...p.config,
                    options: [
                        ...(p.config.options ?? []),
                        ...extra.map((o) => (p.type === 'status' ? { ...o, group: 'todo' } : o)),
                    ],
                };
                await tx.execute(sql `UPDATE db_properties SET config = ${JSON.stringify(p.config)}::jsonb WHERE id = ${p.id}`);
            }
            await bulkInsertRows(tx, ws, dbPage, this.processor, data.map((r) => ({
                title: titleIdx === undefined ? '' : (r[titleIdx] ?? '').slice(0, 200),
                values: map
                    .filter(([, p]) => p.type !== 'title')
                    .map(([i, p]) => [p, cellFromText(p, r[i] ?? '')]),
            })), a.userId);
            ev.emit(ws, 'db.schema_changed', { kind: 'subscribers', pageIds: [dbId] }, { dbId, reload: true });
        });
        if (opts.inWorker)
            await this.conn.redis.del(jobUploadKey(body.uploadId));
        await this.auditCsv(a, 'db.csv_imported', dbId, { mode: 'append', rows: data.length });
        return { mode: 'done', databaseId: dbId, rows: data.length };
    }
    /** 보기 기준(필터·정렬·보이는 속성) 내보내기 — UTF-8 BOM */
    async exportCsv(a, dbId, viewId) {
        const ws = a.workspaceId;
        const dbPage = await this.dbs.page(a, dbId, 'page.export');
        const v = (await loadViews(this.db, ws, dbId)).find((x) => x.id === viewId.toLowerCase());
        if (!v)
            throw new DomainError('NOT_FOUND');
        const props = await loadProperties(this.db, ws, dbId);
        const cfg = viewConfig(v.config);
        const visible = cfg.visibleProps?.length
            ? cfg.visibleProps
                .map((id) => props.find((p) => p.id === id.toLowerCase()))
                .filter((p) => !!p)
            : props;
        const cols = visible.some((p) => p.type === 'title')
            ? visible
            : [props.find((p) => p.type === 'title'), ...visible];
        const { rows: me } = await this.db.execute(sql `SELECT timezone FROM users WHERE id = ${a.userId}`);
        const c = compileView({
            workspaceId: ws,
            databaseId: dbId,
            userId: a.userId,
            timezone: me[0]?.timezone ?? 'Asia/Seoul',
            props: new Map(props.map((p) => [p.id, p])),
        }, cfg, v.type, v.id);
        const { rows: ids } = await this.db.execute(sql `
      SELECT r.id FROM pages r ${c.joins}
       WHERE r.workspace_id = ${ws} AND r.database_id = ${dbId} AND r.kind = 'row' AND r.deleted_at IS NULL AND ${c.where}
       ORDER BY ${c.orderBy} LIMIT ${DB_LIMITS.rowsMax}`);
        const out = [cols.map((p) => p.name)];
        const names = new Map();
        for (let i = 0; i < ids.length; i += 1000) {
            const rows = await loadRows(this.db, ws, dbId, ids.slice(i, i + 1000).map((r) => r.id), props);
            const people = new Set();
            for (const r of rows)
                for (const p of cols)
                    if (p.type === 'person')
                        for (const id of r.values[p.id] ?? [])
                            people.add(id);
                    else if ((p.type === 'created_by' || p.type === 'updated_by') && r.values[p.id])
                        people.add(r.values[p.id]);
            for (const [id, u] of await this.users.load(ws, [...people].filter((x) => !names.has(x))))
                names.set(id, u.name);
            for (const r of rows)
                out.push(cols.map((p) => textOfValue(p, r.values[p.id], (id) => names.get(id) ?? '')));
        }
        void this.perms;
        await this.auditCsv(a, 'db.csv_exported', dbId, { viewId: v.id, rows: out.length - 1 });
        return { filename: `${dbPage.title || 'database'}.csv`, body: formatCsv(out) };
    }
};
CsvService = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(Publisher)),
    __param(3, Inject(PagesService)),
    __param(4, Inject(DatabasesService)),
    __param(5, Inject(UserRefs)),
    __param(6, Inject(STORAGE)),
    __param(7, Inject(CONNECTIONS)),
    __param(8, Inject(PROCESSOR)),
    __metadata("design:paramtypes", [Object, PermissionService,
        Publisher,
        PagesService,
        DatabasesService,
        UserRefs, Object, Object, Object])
], CsvService);
export { CsvService };
//# sourceMappingURL=csv.service.js.map