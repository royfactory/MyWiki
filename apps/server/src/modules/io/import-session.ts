import { createHash } from 'node:crypto';
import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import {
  IO_LIMITS,
  isImageMime,
  LIMITS,
  PAGE_TITLE_MAX,
  WorkspaceSettings,
  type ImportReport,
  type ImportTarget,
  type ImportWarningCode,
} from '@libro/shared';
import type { JSONContent } from '@libro/editor';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { Actor } from '../../common/auth/context.js';
import { DomainError } from '../../common/errors/domain-error.js';
import type { PermissionService } from '../../common/permission/permission.service.js';
import { uuidArray } from '../../common/permission/permission.service.js';
import type { CollabCommandClient } from '../../collab/command-client.js';
import type { DocumentProcessor } from '../../collab/document-processor.js';
import type { Publisher } from '../../realtime/publisher/publisher.js';
import { getPage, sortKeyFor, toTreeItemEvent, type PageRow } from '../pages/page.repo.js';
import type { PagesService, ResolvedTarget } from '../pages/pages.service.js';
import { buildDocument, insertPage } from '../pages/page.writer.js';
import { stripFileNodes } from '../../collab/file-nodes.js';
import { convertPool } from './convert/convert-pool.js';
import type { ConvertTasks, TaskName } from './convert/convert-tasks.js';
import { snapshotPage } from '../versions/snapshot.js';
import type { ImportFileRef } from './convert/html-import.js';
import { IoFailure } from './io-errors.js';

// IO-01~03 가져오기 공용: 대상 위치 확인(실행 시 다시), 페이지 만들기(트리 순서), 이미지·첨부 올리기, 기존 페이지에 넣기,
// 보고(변환하지 못한 것). 본문을 바꾸는 것은 새 페이지 생성 트랜잭션 또는 collab 내부 명령뿐 (ADR-10)

export interface ImportDeps {
  db: Database;
  storage: StorageProvider;
  publisher: Publisher;
  perms: PermissionService;
  pages: PagesService;
  processor: DocumentProcessor;
  collab: CollabCommandClient;
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const mimeByName = (name: string) =>
  EXT_MIME[name.toLowerCase().split('.').pop() ?? ''] ?? 'application/octet-stream';
/** 이미지 블록으로 넣는 형식 (SVG는 첨부로) */
export const isRasterImage = (mime: string) => isImageMime(mime) && mime !== 'image/svg+xml';

export const cleanTitle = (t: string) =>
  t
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PAGE_TITLE_MAX);

/** 위치(새 페이지의 부모 자리) */
type Parent = { kind: 'target'; t: ResolvedTarget } | { kind: 'page'; row: PageRow };

export interface PlannedPage {
  id: string;
  title: string;
  /** 본문을 만든다 (이미지 올리기 포함). 만들기 직전에 부른다 */
  build: () => Promise<JSONContent | null>;
  children: PlannedPage[];
}

type PendingFile = {
  id: string;
  key: string;
  name: string;
  mime: string;
  size: number;
};

export class ImportSession {
  readonly createdPageIds: string[] = [];
  fileCount = 0;
  private warnings = new Map<ImportWarningCode, { count: number; details: string[] }>();
  private pendingFiles: PendingFile[] = [];
  /** M5 보안 M-1: 작업 전체 마감 (IO_LIMITS.importTimeoutMs) */
  readonly deadline = Date.now() + IO_LIMITS.importTimeoutMs;

  /** 변환을 worker_threads에서 (파일당 IO_LIMITS.convertTimeoutMs, 작업 마감 안에서). 넘기면 IO_TIMEOUT */
  convert<N extends TaskName>(fn: N, ...args: Parameters<ConvertTasks[N]>) {
    const left = this.deadline - Date.now();
    return convertPool().run(fn, args, Math.min(IO_LIMITS.convertTimeoutMs, left));
  }

  /** H-1: 이번 가져오기에서 올린 fileId (본문·첨부는 이것만 허용) */
  private readonly uploadedIds = new Set<string>();
  private maxFileBytes: number = IO_LIMITS.importFileMaxBytes;
  private total = 1;
  private done = 0;

  constructor(
    private readonly d: ImportDeps,
    readonly actor: Actor,
    readonly target: ImportTarget,
    private readonly onProgress: (pct: number) => Promise<void>,
  ) {}

  get ws() {
    return this.actor.workspaceId;
  }

  warn(code: ImportWarningCode, detail?: string) {
    const w = this.warnings.get(code) ?? { count: 0, details: [] };
    w.count++;
    if (detail && w.details.length < 20 && !w.details.includes(detail.slice(0, 200)))
      w.details.push(detail.slice(0, 200));
    this.warnings.set(code, w);
  }

  /** sanitize가 버린 것 → unsupported_content */
  noteRemoved(removed: string[], where: string) {
    const real = removed.filter((r) => !r.startsWith('attr:') || !r.endsWith('.blockId'));
    if (real.length) this.warn('unsupported_content', `${where}: ${real.slice(0, 5).join(', ')}`);
  }

  report(): ImportReport {
    return {
      pageCount: this.createdPageIds.length,
      fileCount: this.fileCount,
      warnings: [...this.warnings].map(([code, w]) => ({
        code,
        count: w.count,
        details: w.details,
      })),
    };
  }

  async init() {
    const { rows } = await this.d.db.execute<{ settings: unknown }>(
      sql`SELECT settings FROM workspaces WHERE id = ${this.ws}`,
    );
    const mb = WorkspaceSettings.parse(rows[0]?.settings ?? {}).maxFileMb;
    this.maxFileBytes = Math.min(IO_LIMITS.importFileMaxBytes, mb * 1024 * 1024);
  }

  /** 실행할 때 위치 권한을 다시 확인한다 (권한을 잃었으면 IO_TARGET_UNAVAILABLE) */
  async resolveParent(forChildren: boolean): Promise<Parent> {
    try {
      const t = this.target;
      if (t.pageId) {
        await this.d.perms.assert(this.actor, forChildren ? 'page.import' : 'page.edit', t.pageId);
        const row = await getPage(this.d.db, this.ws, t.pageId);
        if (!row || row.deleted_at) throw new DomainError('NOT_FOUND');
        if (forChildren && row.kind !== 'page')
          throw new DomainError(
            'VALIDATION_FAILED',
            '이 페이지 아래에는 하위 페이지를 둘 수 없습니다',
          );
        return { kind: 'page', row };
      }
      if (t.parentId) await this.d.perms.assert(this.actor, 'page.import', t.parentId);
      const r = await this.d.pages.resolveTarget(this.d.db, this.actor, {
        parentId: t.parentId,
        teamspaceId: t.teamspaceId,
        private: t.private,
      });
      return { kind: 'target', t: r };
    } catch (err) {
      if (err instanceof DomainError)
        throw new IoFailure('IO_TARGET_UNAVAILABLE', '가져올 위치가 없거나 권한이 없습니다');
      throw err;
    }
  }

  /** 이미지·첨부 하나를 스토리지에 올린다 (DB 행은 그 파일을 쓰는 페이지와 같은 트랜잭션에서) */
  async uploadFile(name: string, data: Uint8Array, mime: string): Promise<ImportFileRef | null> {
    const safeName = cleanTitle(name.replace(/[/\\]/g, '_')).slice(0, 255) || 'file';
    if (data.byteLength > this.maxFileBytes) {
      this.warn('file_too_large', safeName);
      return null;
    }
    if (!data.byteLength) return null;
    const id = uuidv7();
    const key = `ws/${this.ws}/files/${id}/${createHash('sha256').update(safeName).digest('hex').slice(0, 16)}`;
    await this.d.storage.put(key, data, mime);
    this.pendingFiles.push({ id, key, name: safeName, mime, size: data.byteLength });
    this.uploadedIds.add(id);
    this.fileCount++;
    return { fileId: id, name: safeName, size: data.byteLength, mime };
  }

  private async flushFiles(
    tx: Parameters<Parameters<Publisher['run']>[0]>[0],
    ev: Parameters<Parameters<Publisher['run']>[0]>[1],
    pageId: string | null,
  ) {
    const files = this.pendingFiles;
    this.pendingFiles = [];
    for (const f of files) {
      await tx.execute(sql`
        INSERT INTO files (id, workspace_id, page_id, uploader_id, storage_key, name, mime, size, status)
        VALUES (${f.id}, ${this.ws}, ${pageId}, ${this.actor.userId}, ${f.key}, ${f.name}, ${f.mime}, ${f.size}, 'pending')`);
      ev.job(this.ws, 'file.process', { fileId: f.id }, { dedupeKey: `file.process:${f.id}` });
    }
    return files.map((f) => f.id);
  }

  /** 계획한 페이지 트리를 위치 아래에 만든다 (트리 순서 유지). 페이지 수 상한을 넘으면 자른다 */
  async createTree(roots: PlannedPage[]) {
    const all: PlannedPage[] = [];
    const walk = (ns: PlannedPage[]) => ns.forEach((n) => (all.push(n), walk(n.children)));
    walk(roots);
    if (!all.length) throw new IoFailure('IO_NOTHING_TO_IMPORT', '가져올 문서가 없습니다');
    let budget = IO_LIMITS.importPagesMax;
    if (all.length > budget) this.warn('pages_truncated', `${all.length} > ${budget}`);
    this.total = Math.min(all.length, budget);
    const parent = await this.resolveParent(true);
    const visit = async (nodes: PlannedPage[], p: Parent) => {
      for (const n of nodes) {
        if (budget <= 0) return;
        budget--;
        const row = await this.createPage(p, n);
        await this.tick();
        // 깊이 상한이면 더 깊은 하위는 같은 부모에 둔다
        await visit(n.children, row.depth + 1 >= LIMITS.treeDepthMax ? p : { kind: 'page', row });
      }
    };
    await visit(roots, parent);
  }

  private async tick() {
    this.done++;
    await this.onProgress(Math.min(99, Math.round((this.done / this.total) * 100)));
  }

  /** H-1: 본문의 파일 노드는 이번 가져오기에서 올린 파일만 */
  private onlySessionFiles(json: JSONContent): JSONContent {
    return stripFileNodes(json, this.uploadedIds);
  }

  private async createPage(p: Parent, n: PlannedPage): Promise<PageRow> {
    const built = await n.build();
    const json = built ? this.onlySessionFiles(built) : built;
    const title = cleanTitle(n.title);
    const doc = buildDocument(this.d.processor, json, title);
    const placement =
      p.kind === 'target'
        ? p.t.placement
        : {
            parentId: p.row.id,
            teamspaceId: p.row.teamspace_id,
            ownerUserId: p.row.teamspace_id ? null : p.row.owner_user_id,
          };
    const parent =
      p.kind === 'target'
        ? p.t.parent
        : {
            id: p.row.id,
            ancestorIds: p.row.ancestor_ids,
            inheritPath: p.row.inherit_path,
            boundaryPageId: p.row.boundary_page_id,
            depth: p.row.depth,
          };
    const { result } = await this.d.publisher.run(async (tx, ev) => {
      const fileIds = await this.flushFiles(tx, ev, null);
      const sortKey = await sortKeyFor(tx, this.ws, placement, {});
      const row = await insertPage(
        tx,
        this.ws,
        {
          id: n.id,
          placement,
          parent,
          sortKey,
          kind: 'page',
          title,
          icon: null,
          createdBy: this.actor.userId,
        },
        doc,
        this.d.processor.schemaVersion,
        async (ids) => new Set(ids.filter((i) => this.uploadedIds.has(i))),
      );
      if (fileIds.length)
        await tx.execute(
          sql`UPDATE files SET page_id = ${row.id} WHERE workspace_id = ${this.ws} AND id = ANY(${uuidArray(fileIds)})`,
        );
      ev.emit(
        this.ws,
        'page.created',
        { kind: 'pages', pageIds: [row.id] },
        { page: toTreeItemEvent(row) },
      );
      return row;
    });
    this.createdPageIds.push(result.id);
    return result;
  }

  /** 기존 페이지 본문에 넣는다: before_import 버전 → collab 명령(append_blocks / replace_content) */
  async intoExisting(build: () => Promise<JSONContent | null>) {
    const p = await this.resolveParent(false);
    if (p.kind !== 'page') throw new Error('intoExisting without pageId');
    this.total = 1;
    const json = this.onlySessionFiles((await build()) ?? { type: 'doc', content: [] });
    const pageId = p.row.id;
    const allowFileIds = [...this.uploadedIds];
    await this.d.publisher.run(async (tx, ev) => {
      await this.flushFiles(tx, ev, pageId);
    });
    await snapshotPage(this.d.db, this.ws, pageId, 'before_import', [this.actor.userId]);
    const blocks = (json.content ?? []) as Array<{ type: string } & Record<string, unknown>>;
    if (this.target.mode === 'replace')
      await this.d.collab.send(pageId, {
        type: 'replace_content',
        payload: { contentJson: { ...json, type: 'doc' }, allowFileIds },
        actorId: this.actor.userId,
        reason: 'import',
      });
    else
      for (let i = 0; i < blocks.length; i += 1000)
        await this.d.collab.send(pageId, {
          type: 'append_blocks',
          payload: { blocks: blocks.slice(i, i + 1000), allowFileIds },
          actorId: this.actor.userId,
          reason: 'import',
        });
    await this.tick();
  }
}
