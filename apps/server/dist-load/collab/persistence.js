import { pageDocuments, pages, searchDocs } from '@libro/db';
import { LIMITS } from '@libro/shared';
import { and, eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { removeFileNodes } from './file-nodes.js';
/** 파일 게이트가 지운 변경의 origin (클라이언트 편집으로 세지 않는다) */
export const FILE_GATE_ORIGIN = 'file-gate';
import { DomainError } from '../common/errors/domain-error.js';
import { blockHashes, changeRatio, loadVerification, VERIFY_MODIFIED_RATIO, } from '../modules/verifications/verification.repo.js';
import { autoFollow } from '../modules/notifications/notify.js';
import { uuidArray } from '../common/permission/permission.service.js';
// 04 §6.3 본문 저장. page_documents를 쓰는 곳은 여기 하나다 (ADR-10).
class VersionConflict extends Error {
}
export class DocumentStore {
    o;
    /** 저장 충돌 횟수 (지표) */
    conflicts = 0;
    constructor(o) {
        this.o = o;
    }
    fileFilter(ws, gate) {
        if ('trusted' in gate || !this.o.canViewFile)
            return undefined;
        const check = this.o.canViewFile;
        const extra = new Set((gate.allowFileIds ?? []).map((f) => f.toLowerCase()));
        return async (ids) => {
            const ok = new Set();
            for (const id of ids) {
                if (extra.has(id)) {
                    ok.add(id);
                    continue;
                }
                let all = true;
                for (const u of gate.editors)
                    if (!(await check(ws, u, id)))
                        all = false;
                if (all && gate.editors.length)
                    ok.add(id);
            }
            return ok;
        };
    }
    /**
     * 저장 전 첨부 검사: 아직 이 페이지에 첨부되지 않은 fileId 중 허용되지 않은 것은 노드째 본문에서 지운다
     * (Y.Doc에 반영 → 모든 클라이언트). 허용된 집합을 돌려준다 (replaceDerived가 그대로 쓴다)
     */
    async gateFiles(ws, pageId, doc, processed, filter) {
        const { rows } = await this.o.db.execute(sql `SELECT file_id FROM page_attachments WHERE page_id = ${pageId} AND workspace_id = ${ws}`);
        const attached = new Set(rows.map((r) => r.file_id));
        const fresh = processed.fileIds.filter((f) => !attached.has(f));
        if (!fresh.length)
            return { rejected: [], allowed: new Set() };
        const allowed = await filter(fresh);
        const rejected = fresh.filter((f) => !allowed.has(f));
        if (rejected.length)
            removeFileNodes(doc, new Set(rejected), FILE_GATE_ORIGIN);
        return { rejected, allowed };
    }
    /** DB 상태를 불러온다. 페이지가 없으면(또는 다른 워크스페이스) NOT_FOUND */
    async load(workspaceId, pageId) {
        const [p] = await this.o.db
            .select({ id: pages.id })
            .from(pages)
            .where(and(eq(pages.id, pageId), eq(pages.workspaceId, workspaceId)));
        if (!p)
            throw new DomainError('NOT_FOUND');
        const [d] = await this.o.db
            .select({ state: pageDocuments.ydocState, docVersion: pageDocuments.docVersion })
            .from(pageDocuments)
            .where(and(eq(pageDocuments.pageId, pageId), eq(pageDocuments.workspaceId, workspaceId)));
        return { state: d?.state ?? null, docVersion: d?.docVersion ?? 0 };
    }
    /**
     * 한 트랜잭션: page_documents UPSERT(doc_version+1, 낙관적 잠금) + pages 제목·편집자 + search_docs + 이벤트.
     * 충돌하면 DB 상태를 Y.Doc에 merge하고 다시 저장한다 (CRDT라 merge는 안전, 04 §6.3)
     */
    async store(workspaceId, pageId, doc, updatedBy, gate, mentionActor) {
        for (let attempt = 0;; attempt++) {
            try {
                return await this.storeOnce(workspaceId, pageId, doc, updatedBy, gate, mentionActor);
            }
            catch (err) {
                if (!(err instanceof VersionConflict) || attempt >= 4)
                    throw err;
                this.conflicts++;
                const { state } = await this.load(workspaceId, pageId);
                if (state)
                    Y.applyUpdate(doc, state, 'db-merge');
            }
        }
    }
    async storeOnce(workspaceId, pageId, doc, updatedBy, gate, mentionActor) {
        const effectiveGate = gate ?? (updatedBy ? { editors: [updatedBy] } : { trusted: true });
        const filter = this.fileFilter(workspaceId, effectiveGate);
        let processed = this.o.processor.process(doc);
        let preAllowed = null;
        if (filter) {
            const g = await this.gateFiles(workspaceId, pageId, doc, processed, filter);
            preAllowed = g.allowed;
            if (g.rejected.length) {
                this.o.logger.warn({ pageId, rejected: g.rejected.length }, 'collab: 볼 수 없는 파일 노드를 본문에서 지움');
                processed = this.o.processor.process(doc);
            }
        }
        const state = Y.encodeStateAsUpdate(doc);
        const pre = preAllowed;
        const allowedFilter = pre
            ? async (ids) => new Set(ids.filter((i) => pre.has(i)))
            : undefined;
        if (processed.sanitized)
            this.o.logger.warn({ pageId, removed: processed.removed }, 'collab: 정화 결과가 원본과 다름');
        if (state.byteLength > LIMITS.docWarnBytes)
            this.o.logger.warn({ pageId, bytes: state.byteLength }, 'collab: 큰 문서');
        const { result } = await this.o.publisher.run(async (tx, events) => {
            const [cur] = await tx
                .select({ docVersion: pageDocuments.docVersion, contentHash: pageDocuments.contentHash })
                .from(pageDocuments)
                .where(and(eq(pageDocuments.pageId, pageId), eq(pageDocuments.workspaceId, workspaceId)));
            const [page] = await tx
                .select({ title: pages.title })
                .from(pages)
                .where(and(eq(pages.id, pageId), eq(pages.workspaceId, workspaceId)));
            if (!page)
                throw new DomainError('NOT_FOUND');
            const titleChanged = page.title !== processed.title;
            if (cur && cur.contentHash === processed.contentHash && !titleChanged)
                return {
                    docVersion: cur.docVersion,
                    bytes: state.byteLength,
                    skipped: true,
                    titleChanged: false,
                };
            const now = new Date();
            let docVersion;
            if (!cur) {
                const ins = await tx
                    .insert(pageDocuments)
                    .values({
                    pageId,
                    workspaceId,
                    ydocState: state,
                    contentJson: processed.contentJson,
                    textContent: processed.textContent,
                    docVersion: 1,
                    byteSize: state.byteLength,
                    contentHash: processed.contentHash,
                    schemaVersion: this.o.processor.schemaVersion,
                    updatedAt: now,
                    updatedBy,
                })
                    .onConflictDoNothing()
                    .returning({ v: pageDocuments.docVersion });
                if (!ins[0])
                    throw new VersionConflict();
                docVersion = 1;
            }
            else {
                const upd = await tx
                    .update(pageDocuments)
                    .set({
                    ydocState: state,
                    contentJson: processed.contentJson,
                    textContent: processed.textContent,
                    docVersion: sql `${pageDocuments.docVersion} + 1`,
                    byteSize: state.byteLength,
                    contentHash: processed.contentHash,
                    schemaVersion: this.o.processor.schemaVersion,
                    updatedAt: now,
                    updatedBy,
                })
                    .where(and(eq(pageDocuments.pageId, pageId), eq(pageDocuments.docVersion, cur.docVersion)))
                    .returning({ v: pageDocuments.docVersion });
                if (!upd[0])
                    throw new VersionConflict();
                docVersion = upd[0].v;
            }
            await tx
                .update(pages)
                .set({ title: processed.title, updatedAt: now, ...(updatedBy ? { updatedBy } : {}) })
                .where(and(eq(pages.id, pageId), eq(pages.workspaceId, workspaceId)));
            // M2 보안 M-3: 멘션마다 넣은 사람. 모르면 편집자가 한 명(서버 명령이면 명령한 사람)일 때만 그 사람, 아니면 null
            const editorList = gate && 'editors' in gate ? gate.editors : updatedBy ? [updatedBy] : [];
            const single = editorList.length === 1 ? editorList[0] : editorList.length === 0 ? updatedBy : null;
            const actorOf = (u, b) => {
                const who = mentionActor?.(u, b);
                return who !== undefined ? who : single;
            };
            const derived = await replaceDerived(tx, workspaceId, pageId, processed, actorOf, allowedFilter);
            // NOTI-02 편집한 사람 자동 팔로우, LINK-01 새로 생긴 사람 멘션만 알림 작업으로 (권한·세션 중복은 worker)
            const editors = gate && 'editors' in gate ? gate.editors : updatedBy ? [updatedBy] : [];
            await autoFollow(tx, workspaceId, pageId, editors, 'edited');
            if (derived.newMentions.length && (updatedBy || editors.length))
                events.job(workspaceId, 'notify.mention', {
                    pageId,
                    actorId: single,
                    mentions: derived.newMentions.map((m) => ({
                        ...m,
                        actorId: actorOf(m.userId, m.blockId),
                    })),
                });
            // VRF-01 검증 후 블록의 30% 이상이 바뀌면 "검증 후 수정됨" (한 번만 켠다)
            const { rows: ver } = await tx.execute(sql `
        SELECT verified_blocks FROM page_verifications WHERE page_id = ${pageId} AND NOT modified_after FOR UPDATE`);
            if (ver[0] &&
                changeRatio(ver[0].verified_blocks ?? {}, blockHashes(processed.contentJson)) >= VERIFY_MODIFIED_RATIO) {
                await tx.execute(sql `UPDATE page_verifications SET modified_after = true WHERE page_id = ${pageId}`);
                if (this.o.users)
                    events.emit(workspaceId, 'verification.changed', { kind: 'pages', pageIds: [pageId] }, { pageId, verification: await loadVerification(tx, this.o.users, workspaceId, pageId) });
            }
            const cut = processed.bodyText.length > LIMITS.searchBodyMaxChars;
            await tx
                .update(searchDocs)
                .set({
                title: processed.title,
                bodyText: processed.bodyText.slice(0, LIMITS.searchBodyMaxChars),
                blockOffsets: cut
                    ? processed.blockOffsets.filter((o) => o < LIMITS.searchBodyMaxChars)
                    : processed.blockOffsets,
                blockIds: cut
                    ? processed.blockIds.slice(0, processed.blockOffsets.filter((o) => o < LIMITS.searchBodyMaxChars).length)
                    : processed.blockIds,
                updatedAt: now,
                ...(updatedBy
                    ? {
                        editorIds: sql `(SELECT ARRAY(SELECT DISTINCT unnest(${searchDocs.editorIds} || ARRAY[${updatedBy}]::uuid[])))`,
                    }
                    : {}),
            })
                .where(eq(searchDocs.pageId, pageId));
            events.emit(workspaceId, 'page.content_saved', { kind: 'subscribers', pageIds: [pageId] }, { pageId, docVersion, updatedBy });
            if (titleChanged)
                events.emit(workspaceId, 'page.updated', { kind: 'pages', pageIds: [pageId] }, { pageId, changes: { title: processed.title } });
            return { docVersion, bytes: state.byteLength, skipped: false, titleChanged };
        });
        return result;
    }
}
export async function replaceDerived(tx, ws, pageId, p, 
/** 멘션한 사람 (멘션별로 다를 수 있다, M2 보안 M-3) */
actorId, fileFilter) {
    await tx.execute(sql `DELETE FROM page_links WHERE source_page_id = ${pageId}`);
    const targets = [...new Set(p.pageLinks.map((l) => l.targetPageId))].filter((t) => t !== pageId);
    if (targets.length) {
        const { rows } = await tx.execute(sql `SELECT id FROM pages WHERE workspace_id = ${ws} AND id = ANY(${uuidArray(targets)})`);
        const ok = new Set(rows.map((r) => r.id));
        const links = p.pageLinks.filter((l) => ok.has(l.targetPageId));
        for (const l of links)
            await tx.execute(sql `INSERT INTO page_links (source_page_id, target_page_id, block_id, workspace_id)
        VALUES (${pageId}, ${l.targetPageId}, ${l.blockId}, ${ws}) ON CONFLICT DO NOTHING`);
    }
    // 사람 멘션: 워크스페이스 멤버만
    const existing = (await tx.execute(sql `SELECT user_id, block_id FROM page_mentions WHERE page_id = ${pageId}`)).rows;
    const keyOf = (u, b) => `${u}\0${b}`;
    const have = new Set(existing.map((r) => keyOf(r.user_id, r.block_id)));
    const want = new Set(p.userMentions.map((m) => keyOf(m.userId, m.blockId)));
    for (const r of existing)
        if (!want.has(keyOf(r.user_id, r.block_id)))
            await tx.execute(sql `DELETE FROM page_mentions WHERE page_id = ${pageId} AND user_id = ${r.user_id} AND block_id = ${r.block_id}`);
    const fresh = p.userMentions.filter((m) => !have.has(keyOf(m.userId, m.blockId)));
    const newMentions = [];
    if (fresh.length) {
        const { rows } = await tx.execute(sql `
      SELECT user_id FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ANY(${uuidArray([...new Set(fresh.map((m) => m.userId))])})`);
        const members = new Set(rows.map((r) => r.user_id));
        for (const m of fresh) {
            if (!members.has(m.userId))
                continue;
            await tx.execute(sql `INSERT INTO page_mentions (page_id, user_id, block_id, workspace_id, mentioned_by)
        VALUES (${pageId}, ${m.userId}, ${m.blockId}, ${ws}, ${typeof actorId === 'function' ? actorId(m.userId, m.blockId) : actorId}::uuid) ON CONFLICT DO NOTHING`);
            newMentions.push(m);
        }
    }
    // 이미 연결된 첨부는 유지, 새로 생긴 fileId는 fileFilter(편집한 사람이 볼 수 있는 파일)만 연결한다
    const before = new Set((await tx.execute(sql `SELECT file_id FROM page_attachments WHERE page_id = ${pageId}`)).rows.map((r) => r.file_id));
    const freshFiles = p.fileIds.filter((f) => !before.has(f));
    const allowed = fileFilter ? await fileFilter(freshFiles) : new Set(freshFiles);
    const rejectedFiles = freshFiles.filter((f) => !allowed.has(f));
    const keep = p.fileIds.filter((f) => before.has(f) || allowed.has(f));
    await tx.execute(sql `DELETE FROM page_attachments WHERE page_id = ${pageId}`);
    if (keep.length)
        await tx.execute(sql `
      INSERT INTO page_attachments (page_id, file_id, workspace_id)
      SELECT ${pageId}, f.id, ${ws} FROM files f WHERE f.workspace_id = ${ws} AND f.id = ANY(${uuidArray(keep)})
      ON CONFLICT DO NOTHING`);
    await tx.execute(sql `DELETE FROM page_headings WHERE page_id = ${pageId}`);
    for (const [i, h] of p.headings.entries())
        await tx.execute(sql `INSERT INTO page_headings (page_id, block_id, workspace_id, level, text, ord)
      VALUES (${pageId}, ${h.blockId}, ${ws}, ${Math.min(3, Math.max(1, h.level))}, ${h.text}, ${i})`);
    return { newMentions, rejectedFiles };
}
//# sourceMappingURL=persistence.js.map