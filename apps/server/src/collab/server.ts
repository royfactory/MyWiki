import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { Hocuspocus, type Connection, type Document, type Extension } from '@hocuspocus/server';
import { Redis as RedisExtension } from '@hocuspocus/extension-redis';
import {
  COLLAB_AUTH_FAILURE,
  COLLAB_CLOSE,
  CollabCommand,
  LIMITS,
  parseCollabDocumentName,
  TIMINGS,
  YDOC_FIELDS,
  type CollabStatusMessage,
  type PageRole,
} from '@libro/shared';
import { Redis } from 'ioredis';
import { WebSocketServer, type WebSocket } from 'ws';
import * as Y from 'yjs';
import type { Config } from '../config.js';
import type { Connections } from '../common/infra/connections.js';
import type { Logger } from '../common/infra/logger.js';
import { stripBasePath } from '../common/infra/base-path.js';
import { handleOpsRequest } from '../common/infra/ops-http.js';
import {
  collabConnections,
  collabDocuments,
  collabDocumentSize,
  collabStoreDuration,
  collabStoreFailures,
  collabUpdatesRejected,
  installRoleMetrics,
  redisErrors,
} from '../common/metrics/metrics.js';
import { consumeTicket } from '../common/auth/tickets.js';
import { SessionService } from '../common/auth/session.service.js';
import { COLLAB_PERM_CHANNEL, PermissionService } from '../common/permission/permission.service.js';
import { Publisher } from '../realtime/publisher/publisher.js';
import { UserRefs } from '../modules/users/user-refs.js';
import { UrlSigner } from '../common/security/url-signer.js';
import { createEditorProcessor, type DocumentProcessor } from './document-processor.js';
import { DocumentStore, type FileGate, type MentionActorOf } from './persistence.js';
import { enforceTableLimits, mentionActors, scrubMentionLabels } from './mentions.js';
import { migrateLegacyFragment } from './legacy.js';
import { COLLAB_CONN_REFRESH_MS, CollabConnectionLimiter } from './connection-limit.js';
import { recordEdit } from '../modules/versions/snapshot.js';
import {
  getSchema,
  replaceContent,
  sanitize,
  setTitle,
  yDocToJson,
  type JSONContent,
} from '@libro/editor';

// 04 §6 공동 편집 서버 (Hocuspocus, 포트 4203, 경로 {base}collab).
// - onAuthenticate: collab 티켓(60초 1회용) + can() → edit 미만·잠금이면 readOnly (COL-01)
// - onLoadDocument / onStoreDocument: page_documents (2초 디바운스, 최대 2초, doc_version 낙관적 잠금)
// - 권한 재평가: libro:collab:perm, 세션 폐기: libro:user:* (COL-07, AUTH-03)
// - 내부 명령: POST /internal/docs/:pageId/commands (서비스 토큰, 04 §6.4)

export interface CollabContext {
  userId: string;
  sessionId: string;
  workspaceId: string;
  pageId: string;
  role: PageRole;
  /** awareness에 강제로 넣는 표시 이름 */
  name?: string;
  /**
   * QA2 C1: 이 연결의 readOnly·역할을 마지막으로 정할 때 본 권한 신호 번호(워크스페이스별, permSeq).
   * 이보다 새 신호가 왔으면 쓰기 메시지를 적용하기 전에 다시 판정한다
   */
  permSeq?: number;
}

export interface CollabServerOptions {
  config: Config;
  connections: Connections;
  logger: Logger;
  version: string;
  processor?: DocumentProcessor;
  /** 테스트에서 디바운스를 줄인다 */
  debounceMs?: number;
  maxDebounceMs?: number;
  /** 세션 확인 주기 (테스트에서 줄인다) */
  sessionCheckMs?: number;
  /** Redis 확장 (여러 인스턴스). 테스트에서 끌 수 있다 */
  redisExtension?: boolean;
}

const statusMessage = (m: CollabStatusMessage) => JSON.stringify(m);

/**
 * Hocuspocus 메시지에서 문서를 바꾸는 종류만 골라낸다 (QA2 C1). 형식: varString(주소) varUint(종류) [varUint(동기 단계)]
 * 종류 0 Sync·4 SyncReply의 단계 1 = sync step2, 2 = update. 그 밖(step1·awareness·stateless·auth…)은 null
 */
export function writeKind(msg: Uint8Array): 'step2' | 'update' | null {
  let pos = 0;
  const varUint = () => {
    let n = 0;
    let mult = 1;
    for (;;) {
      if (pos >= msg.length) throw new Error('short');
      const b = msg[pos++]!;
      n += (b & 0x7f) * mult;
      if (b < 0x80) return n;
      mult *= 128;
      if (mult > 2 ** 53) throw new Error('varint');
    }
  };
  try {
    const addressLength = varUint(); // `pos += varUint()`는 증가 전 pos를 읽으므로 나눠 쓴다
    pos += addressLength; // 주소 문자열을 건너뛴다
    const type = varUint();
    if (type !== 0 && type !== 4) return null;
    const step = varUint();
    return step === 1 ? 'step2' : step === 2 ? 'update' : null;
  } catch {
    return null;
  }
}

export function createCollabServer(o: CollabServerOptions) {
  const { config, connections, logger } = o;
  const perms = new PermissionService(connections.db, connections);
  const sessions = new SessionService(connections.db, connections);
  const publisher = new Publisher(connections.db, connections);
  const store = new DocumentStore({
    db: connections.db,
    publisher,
    processor: o.processor ?? createEditorProcessor({ origins: config.allowedOrigins }),
    logger,
    users: new UserRefs(connections.db, new UrlSigner(config)),
    // M1 보안: 새 첨부는 편집한 사람이 그 파일을 볼 수 있을 때만 연결 (첨부 페이지 또는 처음 올린 페이지 read)
    canViewFile: async (ws, userId, fileId) => {
      const { rows } = await connections.pool.query<{ page_id: string }>(
        `SELECT page_id FROM files WHERE id = $1 AND workspace_id = $2 AND status <> 'rejected' AND page_id IS NOT NULL
         UNION SELECT page_id FROM page_attachments WHERE file_id = $1 AND workspace_id = $2`,
        [fileId, ws],
      );
      const memo = new Map();
      for (const r of rows)
        if (await perms.pageRole({ userId, workspaceId: ws }, r.page_id, memo)) return true;
      return false;
    },
  });
  /** 문서별 마지막 저장 이후 편집한 사용자 (파일 연결 판단) */
  const editorsSince = new Map<string, Set<string>>();
  const schema = getSchema();
  /** 문서별 마지막으로 잰 상태 크기 (COL-06) */
  const sizes = new Map<string, number>();
  const userConnections = (userId: string) => {
    let n = 0;
    for (const doc of hocuspocus.documents.values())
      for (const c of doc.getConnections())
        if ((c.context as CollabContext | undefined)?.userId === userId) n++;
    return n;
  };
  const connLimiter = new CollabConnectionLimiter(
    connections.redis,
    LIMITS.collabConnectionsPerUser,
  );
  const titleTimers = new Map<string, NodeJS.Timeout>();
  /** M2 보안 M-3: 문서별 Yjs clientID → 그 clientID로 업데이트를 보낸 사용자 (둘 이상이면 null) */
  const clientOwners = new Map<string, Map<number, string | null>>();
  /** M2 보안 L-4: 문서별 awareness clientID → 그 clientID를 처음 쓴 연결(socketId) */
  const awarenessOwners = new Map<string, Map<number, string>>();
  const tooLarge = new Set<string>();

  const extensions: Extension[] = [];
  if (o.redisExtension !== false) {
    const u = new URL(config.LIBRO_REDIS_URL);
    extensions.push(
      new RedisExtension({
        host: u.hostname,
        port: Number(u.port || 6379),
        ...(u.password ? { options: { password: decodeURIComponent(u.password) } } : {}),
        prefix: 'hocuspocus',
      }),
    );
  }

  const editable = async (ctx: CollabContext) =>
    (await perms.can(ctx, 'page.edit', ctx.pageId)).allowed;
  /** QA2 C1: 워크스페이스별 권한 신호(libro:collab:perm) 번호. 신호를 받을 때마다 +1 */
  const permSeq = new Map<string, number>();
  const seqOf = (ws: string) => permSeq.get(ws) ?? 0;

  const hocuspocus = new Hocuspocus<CollabContext>({
    name: `libro-collab-${process.pid}`,
    quiet: true,
    debounce: o.debounceMs ?? TIMINGS.collabStoreDebounceMs,
    maxDebounce: o.maxDebounceMs ?? TIMINGS.collabStoreMaxDebounceMs,
    timeout: TIMINGS.heartbeatIntervalMs,
    extensions,

    async onAuthenticate({ token, documentName, connectionConfig, socketId }) {
      const pageId = parseCollabDocumentName(documentName);
      const t = await consumeTicket(connections.redis, 'collab', token);
      if (!pageId || !t || t.pageId !== pageId) throw authError(COLLAB_AUTH_FAILURE.unauthorized);
      if (!(await sessions.isActive(t.sessionId)))
        throw authError(COLLAB_AUTH_FAILURE.unauthorized);
      // QA2 C1: 판정 전에 신호 번호를 잡아 둔다 (판정 도중·연결 등록 전에 온 신호는 쓰기 전에 다시 판정)
      const seq = seqOf(t.workspaceId);
      const read = await perms.can(t, 'page.read', pageId);
      // COL-03 재연결 때 권한을 잃었으면 forbidden → 클라이언트는 로컬 변경을 병합하지 않고 복사 안내
      if (!read.allowed) throw authError(COLLAB_AUTH_FAILURE.forbidden);
      // ADM-05 사용자당 공동 편집 연결 50개 (Redis로 인스턴스 합계. Redis 오류면 이 인스턴스 기준)
      const ok = await connLimiter.acquire(t.userId, socketId, documentName);
      if (
        ok === false ||
        (ok === null && userConnections(t.userId) >= LIMITS.collabConnectionsPerUser)
      )
        throw authError(COLLAB_AUTH_FAILURE.tooManyConnections);
      const { rows: who } = await connections.pool.query<{ name: string }>(
        'SELECT name FROM users WHERE id = $1',
        [t.userId],
      );
      const ctx: CollabContext = {
        userId: t.userId,
        sessionId: t.sessionId,
        workspaceId: t.workspaceId,
        pageId,
        role: read.role,
        name: who[0]?.name ?? '',
        permSeq: seq,
      };
      connectionConfig.readOnly = !(await editable(ctx));
      return ctx;
    },

    async onLoadDocument({ documentName, document, context }) {
      const pageId = parseCollabDocumentName(documentName);
      if (!pageId || !context?.workspaceId) throw new Error('not found');
      const { state } = await store.load(context.workspaceId, pageId);
      if (state) Y.applyUpdate(document, state, 'db-load');
      migrateLegacyFragment(document);
      // M2 보안 M-2·L-5: 복제·가져오기로 들어온 멘션 label도 첫 클라이언트가 받기 전에 정리한다
      await scrubMentionLabels(document, (ids) => loadMemberNames(context.workspaceId, ids)).catch(
        (err) => logger.warn({ err, pageId }, 'collab: 멘션 label 정리 실패'),
      );
      sizes.set(document.name, Y.encodeStateAsUpdate(document).byteLength);
      // 제목 변경은 디바운스 없이(300ms) 저장해 트리·검색에 바로 반영한다 (04 §5.2)
      // M2 보안 M-3: 제목을 실제로 바꾼 연결의 사용자로 저장한다 (불러온 사람이 아니라)
      document.getText(YDOC_FIELDS.title).observe((_e, tr) => {
        const origin = tr.origin as {
          source?: string;
          connection?: { context?: CollabContext };
        } | null;
        const ctx = origin?.source === 'connection' ? origin.connection?.context : undefined;
        if (ctx?.userId) scheduleTitleSave(document, ctx);
      });
      return document;
    },

    async onStoreDocument({ documentName, document, lastContext }) {
      if (crashed) return;
      const pageId = parseCollabDocumentName(documentName);
      const ws = lastContext?.workspaceId ?? workspaceOf.get(documentName);
      if (!pageId || !ws) return;
      await save(document, ws, pageId, lastContext?.userId ?? null);
    },

    async onChange({ documentName, context, update, connection }) {
      if (context?.userId && context.sessionId) {
        const set = editorsSince.get(documentName) ?? new Set<string>();
        set.delete(context.userId);
        set.add(context.userId); // 마지막에 편집한 사람이 끝에 오게
        editorsSince.set(documentName, set);
        if (connection && update) {
          const owners = clientOwners.get(documentName) ?? new Map<number, string | null>();
          clientOwners.set(documentName, owners);
          try {
            for (const st of Y.decodeUpdate(update).structs) {
              const prev = owners.get(st.id.client);
              if (prev === undefined) owners.set(st.id.client, context.userId);
              else if (prev !== context.userId) owners.set(st.id.client, null);
            }
          } catch {
            /* 해석할 수 없는 업데이트는 Yjs가 이미 적용·거부했다 */
          }
        }
      }
    },

    /** 확인 필요 2: awareness의 user.id·user.name을 연결 사용자 값으로 강제 (다른 사람인 척 커서 표시 방지) */
    /** COL-02 보기 권한자(읽기 전용 연결)도 프레즌스에 보이되 커서·선택은 버리고 user만 전달한다 */
    async beforeHandleAwareness({
      context,
      states,
      connection,
      documentName,
      removedClients,
      socketId,
    }) {
      if (!context?.userId) return;
      // M2 보안 L-4: 연결마다 awareness clientID 하나만 (처음 쓴 것). 다른 clientID의 상태·삭제는 버린다
      if (connection && socketId) {
        const owners = awarenessOwners.get(documentName) ?? new Map<number, string>();
        awarenessOwners.set(documentName, owners);
        const mine = () => [...owners].find(([, c]) => c === socketId)?.[0];
        for (const clientId of [...states.keys(), ...removedClients]) {
          if (mine() === undefined && !owners.has(clientId)) owners.set(clientId, socketId);
          if (owners.get(clientId) !== socketId) {
            states.delete(clientId);
            removedClients.delete(clientId);
          }
        }
      }
      for (const [clientId, state] of states) {
        if (!state || typeof state !== 'object') continue;
        const user = (state as { user?: unknown }).user;
        if (connection?.readOnly)
          for (const k of Object.keys(state))
            if (k !== 'user') delete (state as Record<string, unknown>)[k];
        if (user === undefined) continue;
        if (!user || typeof user !== 'object' || Array.isArray(user)) {
          states.delete(clientId);
          continue;
        }
        (state as { user: Record<string, unknown> }).user = {
          ...(user as Record<string, unknown>),
          id: context.userId,
          name: context.name ?? '',
        };
      }
    },

    async connected({ documentName, context, connection }) {
      if (context?.workspaceId) workspaceOf.set(documentName, context.workspaceId);
      // COL-03 연결(재연결) 직후 현재 역할·읽기 전용 여부를 알려 준다
      if (context)
        connection.sendStateless(
          statusMessage({ type: 'connected', role: context.role, readOnly: connection.readOnly }),
        );
      // QA2 C1·C2: 인증 판정 뒤 문서에 등록되기 전에 온 권한 신호는 재평가가 이 연결을 못 봤다 → 지금 다시
      if (context?.sessionId && (context.permSeq ?? 0) < seqOf(context.workspaceId))
        void recheck(connection);
    },

    /**
     * QA2 C1 (COL-03·COL-07): 문서를 바꾸는 메시지(sync step2·update)는 적용 전에 거른다.
     * ① 마지막 판정 뒤 권한 신호가 왔으면 먼저 다시 판정한다(볼 수 없으면 버리고 4403)
     * ② 읽기 전용 연결의 update는 버리고 4409로 끊는다. 읽기 전용의 step2는 Hocuspocus 4.10이 적용하지 않고
     *    SyncStatus(false)만 돌려준다(MessageReceiver readSyncMessage) — 재연결 때마다 오는 정상 메시지라 끊지 않는다
     */
    async beforeHandleMessage({ connection, update, context }) {
      const kind = writeKind(update);
      if (!kind || !context?.sessionId) return;
      if ((context.permSeq ?? 0) < seqOf(context.workspaceId)) {
        await recheck(connection);
        if (!connection.document.hasConnection(connection)) {
          collabUpdatesRejected.inc({ reason: 'forbidden' });
          throw closeError(COLLAB_CLOSE.forbidden, 'forbidden');
        }
      }
      if (connection.readOnly && kind === 'update') rejectReadOnly(connection);
    },

    async beforeSync({ connection, type, payload, document }) {
      // 읽기 전용 연결이 업데이트를 보내면 로그를 남기고 끊는다 (COL-01). Hocuspocus는 적용하지 않는다
      // (beforeHandleMessage가 먼저 거른다. 여기는 두 번째 방어선)
      if (connection.readOnly && type === 2) rejectReadOnly(connection);
      // COL-06 10MB를 넘는 문서는 크기를 늘리는 업데이트를 거부한다 (적용 전에 크기를 재 본다)
      if (!connection.readOnly && (type === 1 || type === 2)) {
        const before = sizes.get(document.name) ?? 0;
        if (before + payload.byteLength > LIMITS.docMaxBytes) {
          const probe = new Y.Doc();
          Y.applyUpdate(probe, Y.encodeStateAsUpdate(document));
          try {
            Y.applyUpdate(probe, payload);
          } catch {
            /* 잘못된 업데이트는 Hocuspocus가 처리한다 */
          }
          const after = Y.encodeStateAsUpdate(probe).byteLength;
          probe.destroy();
          if (after > LIMITS.docMaxBytes && after > before) {
            collabUpdatesRejected.inc({ reason: 'too_large' });
            closeConnection(connection, COLLAB_CLOSE.tooLarge, 'too-large', {
              type: 'doc.too_large',
              bytes: after,
              limit: LIMITS.docMaxBytes,
            });
            throw closeError(COLLAB_CLOSE.tooLarge, 'too-large');
          }
          sizes.set(document.name, after);
        }
      }
    },

    async onDisconnect({ documentName, socketId, context }) {
      if (context?.userId) await connLimiter.release(context.userId, socketId, documentName);
      const owners = awarenessOwners.get(documentName);
      if (owners) for (const [id, c] of owners) if (c === socketId) owners.delete(id);
    },

    async afterUnloadDocument({ documentName }) {
      clientOwners.delete(documentName);
      awarenessOwners.delete(documentName);
      workspaceOf.delete(documentName);
      tooLarge.delete(documentName);
      sizes.delete(documentName);
    },
  });
  const workspaceOf = new Map<string, string>();
  /** 테스트용: 강제 종료를 흉내 낸 뒤에는 아무것도 저장하지 않는다 */
  let crashed = false;

  async function loadMemberNames(ws: string, ids: string[]) {
    const { rows } = await connections.pool.query<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $1 WHERE u.id = ANY($2::uuid[])`,
      [ws, ids],
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function save(
    document: Document,
    ws: string,
    pageId: string,
    userId: string | null,
    trusted = false,
    fileGate?: FileGate,
  ) {
    const editors = editorsSince.get(document.name);
    editorsSince.delete(document.name);
    // M2 보안 M-2·L-5: 페이지 멘션 label은 비우고 사람 멘션 label은 실제 이름으로 (Y.Doc에 반영 → 모든 클라이언트)
    await scrubMentionLabels(document, (ids) => loadMemberNames(ws, ids)).catch((err) =>
      logger.warn({ err, pageId }, 'collab: 멘션 label 정리 실패'),
    );
    // QA B7: 표 상한 (열 50 × 행 500) — 넘친 부분은 잘라내고 경고
    const cutTables = enforceTableLimits(document);
    if (cutTables.rows || cutTables.cells)
      logger.warn({ pageId, ...cutTables }, 'collab: 표 상한 초과분을 잘라냄');
    // M2 보안 M-3: pages.updated_by = 이번 저장 사이 실제 편집한 사람 중 마지막 (없으면 마지막 연결)
    if (!trusted && editors?.size && (!userId || !editors.has(userId)))
      userId = [...editors].at(-1)!;
    const owners = clientOwners.get(document.name);
    const mentionActor: MentionActorOf | undefined =
      trusted || !owners ? undefined : mentionActors(document, owners);
    const gate: FileGate = fileGate
      ? fileGate
      : trusted
        ? { trusted: true }
        : { editors: [...new Set([...(editors ?? []), ...(userId ? [userId] : [])])] };
    let r;
    const timer = collabStoreDuration.startTimer();
    try {
      r = await store.store(
        ws,
        pageId,
        document,
        userId,
        'editors' in gate && gate.editors.length === 0 ? { trusted: true } : gate,
        mentionActor,
      );
      timer({ outcome: 'ok' });
    } catch (err) {
      timer({ outcome: 'error' });
      collabStoreFailures.inc();
      // 저장 실패 시 다음 저장에서 다시 확인하도록 편집자 목록을 되돌린다
      if (editors)
        editorsSince.set(
          document.name,
          new Set([...editors, ...(editorsSince.get(document.name) ?? [])]),
        );
      throw err;
    }
    sizes.set(document.name, r.bytes);
    if (!r.skipped) collabDocumentSize.observe(undefined, r.bytes);
    // VER-01 버전 스냅샷 판단용 편집 기록 (서버 명령은 자체 스냅샷을 만든다)
    if (!r.skipped && !trusted)
      await recordEdit(connections.redis, ws, pageId, 'editors' in gate ? gate.editors : []).catch(
        (err) => logger.warn({ err }, 'collab: 편집 기록 실패'),
      );
    if (r.bytes > LIMITS.docMaxBytes && !tooLarge.has(document.name)) {
      tooLarge.add(document.name);
      document.broadcastStateless(
        statusMessage({ type: 'doc.too_large', bytes: r.bytes, limit: LIMITS.docMaxBytes }),
      );
    } else if (r.bytes > LIMITS.docWarnBytes && !r.skipped) {
      document.broadcastStateless(
        statusMessage({ type: 'doc.large', bytes: r.bytes, limit: LIMITS.docMaxBytes }),
      );
    }
    if (!r.skipped)
      document.broadcastStateless(statusMessage({ type: 'saved', docVersion: r.docVersion }));
    return r;
  }

  function scheduleTitleSave(document: Document, context: CollabContext) {
    clearTimeout(titleTimers.get(document.name));
    titleTimers.set(
      document.name,
      setTimeout(() => {
        titleTimers.delete(document.name);
        save(document, context.workspaceId, context.pageId, context.userId).catch((err) =>
          logger.error({ err, pageId: context.pageId }, 'collab: 제목 저장 실패'),
        );
      }, TIMINGS.collabTitleDebounceMs),
    );
  }

  /**
   * 연결을 코드와 함께 닫는다. Hocuspocus의 문서 단위 close는 클라이언트에 사유 문자열만 보내고 코드(4403 등)는
   * 싣지 않아(provider는 1000으로 받는다) 웹이 종류를 알 수 없었다(QA2 C2). 상태 메시지를 먼저 보내고, 같은 소켓에
   * 다른 문서가 없으면 소켓도 그 코드로 닫는다 (웹은 문서마다 소켓 하나)
   */
  function closeConnection(
    conn: Connection,
    code: number,
    reason: string,
    status?: CollabStatusMessage,
  ) {
    if (!conn.document.hasConnection(conn)) return;
    if (status) conn.sendStateless(statusMessage(status));
    conn.close({ code, reason });
    let shared = false;
    for (const doc of hocuspocus.documents.values())
      for (const c of doc.getConnections()) if (c.socketId === conn.socketId) shared = true;
    const sock = conn.webSocket as {
      readyState: number;
      close(code?: number, reason?: string): void;
    };
    if (!shared && sock.readyState === 1) sock.close(code, reason);
  }

  function rejectReadOnly(conn: Connection): never {
    logger.warn(
      { pageId: conn.context?.pageId, userId: conn.context?.userId },
      'collab: 읽기 전용 연결의 업데이트',
    );
    collabUpdatesRejected.inc({ reason: 'read_only' });
    closeConnection(conn, COLLAB_CLOSE.readOnlyViolation, 'read-only');
    throw closeError(COLLAB_CLOSE.readOnlyViolation, 'read-only');
  }

  // ── 권한 재평가 (COL-07, 5초 목표) ─────────────────────
  const rechecks = new WeakMap<Connection, Promise<void>>();
  /**
   * 연결 하나의 권한을 다시 판정한다 (동시 호출은 하나로 묶고, 판정 도중 새 신호가 오면 한 번 더).
   * 볼 수 없음 → forbidden 상태 메시지 + 4403 종료, edit 미만 → 읽기 전용 + perm 메시지
   */
  function recheck(conn: Connection): Promise<void> {
    const running = rechecks.get(conn);
    if (running) return running;
    const p = (async () => {
      const ctx = conn.context as CollabContext | undefined;
      if (!ctx?.sessionId) return;
      do {
        const seq = seqOf(ctx.workspaceId);
        const read = await perms.can(ctx, 'page.read', ctx.pageId);
        if (!read.allowed) {
          closeConnection(conn, COLLAB_CLOSE.forbidden, 'forbidden', { type: 'forbidden' });
          return;
        }
        const canEdit = await editable(ctx);
        ctx.permSeq = seq;
        if (conn.readOnly === canEdit || ctx.role !== read.role) {
          conn.readOnly = !canEdit;
          ctx.role = read.role;
          conn.sendStateless(statusMessage({ type: 'perm', role: read.role, readOnly: !canEdit }));
        }
      } while (conn.document.hasConnection(conn) && (ctx.permSeq ?? 0) < seqOf(ctx.workspaceId));
    })()
      .catch((err) => logger.error({ err }, 'collab: 권한 재평가 실패'))
      .finally(() => rechecks.delete(conn));
    rechecks.set(conn, p);
    return p;
  }

  async function reevaluate(filter: (ctx: CollabContext) => boolean) {
    const targets: Connection[] = [];
    for (const doc of hocuspocus.documents.values())
      for (const conn of doc.getConnections()) {
        const ctx = conn.context as CollabContext | undefined;
        if (ctx && filter(ctx)) targets.push(conn);
      }
    // 연결마다 순서대로 기다리지 않는다 (연결이 많아도 5초 안에)
    await Promise.all(targets.map((c) => recheck(c)));
  }

  const subscriber = new Redis(config.LIBRO_REDIS_URL, { maxRetriesPerRequest: null });
  subscriber.on('error', () => redisErrors.inc({ client: 'subscriber' }));
  // 09 §4.2 (긁을 때 계산)
  installRoleMetrics('collab', o.version, connections.pool);
  collabDocuments.setCollector(() => [[{}, hocuspocus.getDocumentsCount()]]);
  collabConnections.setCollector(() => [[{}, hocuspocus.getConnectionsCount()]]);
  subscriber.on('message', (channel, raw) => {
    try {
      const msg = JSON.parse(raw) as {
        workspaceId: string;
        pageIds?: string[];
        userIds?: string[];
        scope?: string;
      };
      if (channel !== COLLAB_PERM_CHANNEL) return;
      // QA2 C1: 이 신호보다 먼저 판정한 연결은 쓰기 메시지 전에 다시 판정한다
      permSeq.set(msg.workspaceId, seqOf(msg.workspaceId) + 1);
      const pages = msg.pageIds ? new Set(msg.pageIds) : null;
      const users = msg.userIds ? new Set(msg.userIds) : null;
      void reevaluate(
        (ctx) =>
          ctx.workspaceId === msg.workspaceId &&
          (!pages || pages.has(ctx.pageId)) &&
          (!users || users.has(ctx.userId)),
      );
    } catch {
      /* 무시 */
    }
  });
  subscriber.on('pmessage', (_p, _channel, raw) => {
    try {
      const msg = JSON.parse(raw) as { type?: string; sessionId?: string };
      if (msg.type !== 'session.revoked') return;
      for (const doc of hocuspocus.documents.values())
        for (const conn of doc.getConnections())
          if ((conn.context as CollabContext | undefined)?.sessionId === msg.sessionId)
            closeConnection(conn, COLLAB_CLOSE.unauthorized, 'session revoked');
    } catch {
      /* 무시 */
    }
  });

  // ── 내부 명령 (04 §6.4) ────────────────────────────────
  async function runCommand(pageId: string, body: unknown) {
    const cmd = CollabCommand.parse(body);
    const { rows } = await connections.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM pages WHERE id = $1',
      [pageId],
    );
    const ws = rows[0]?.workspace_id;
    if (!ws)
      return {
        status: 404 as const,
        body: { error: { code: 'NOT_FOUND', message: '페이지가 없습니다' } },
      };
    const ctx: CollabContext = {
      userId: cmd.actorId,
      sessionId: '',
      workspaceId: ws,
      pageId,
      role: 'full',
    };
    const dc = await hocuspocus.openDirectConnection(`page:${pageId}`, ctx);
    try {
      let affected = 0;
      await dc.transact((doc) => {
        if (cmd.type === 'set_title') {
          setTitle(doc, cmd.payload.title, cmd.actorId);
          return;
        }
        const current = sanitize(yDocToJson(doc), schema).doc;
        let next: JSONContent;
        if (cmd.type === 'replace_content') next = sanitize(cmd.payload.contentJson, schema).doc;
        else if (cmd.type === 'append_blocks') {
          const added =
            sanitize({ type: 'doc', content: cmd.payload.blocks }, schema).doc.content ?? [];
          affected = added.length;
          // 빈 문단 하나뿐인 문서면 그 자리를 바꾼다
          const cur = current.content ?? [];
          const empty =
            cur.length === 1 && cur[0]!.type === 'paragraph' && !cur[0]!.content?.length;
          next = { type: 'doc', content: [...(empty ? [] : cur), ...added] };
        } else {
          const ids = new Set(cmd.payload.blockIds);
          const kept = (current.content ?? []).filter(
            (n) => !ids.has(String(n.attrs?.blockId ?? '')),
          );
          affected = (current.content?.length ?? 0) - kept.length;
          next = { type: 'doc', content: kept.length ? kept : [{ type: 'paragraph' }] };
        }
        replaceContent(doc, next, cmd.actorId, schema);
        if (cmd.type === 'replace_content' && cmd.payload.title !== undefined)
          setTitle(doc, cmd.payload.title, cmd.actorId);
      });
      // M3·M4 보안 높음 1: 복원·템플릿·블록 옮기기·가져오기도 명령한 사람 기준으로 첨부를 거른다
      // (원본에 이미 첨부된 파일·이번 가져오기 업로드 allowFileIds는 허용)
      const allowFileIds =
        cmd.type === 'replace_content' || cmd.type === 'append_blocks'
          ? cmd.payload.allowFileIds
          : undefined;
      // M5 보안 H-1: 가져오기도 trusted가 아니다 — 이번 가져오기에서 올린 파일(allowFileIds)만 허용
      const fileGate: FileGate = {
        editors: [cmd.actorId],
        ...(allowFileIds ? { allowFileIds } : {}),
      };
      const r = await save(dc.document!, ws, pageId, cmd.actorId, true, fileGate);
      if (cmd.type === 'replace_content') {
        const { rows: who } = await connections.pool.query<{ name: string }>(
          'SELECT name FROM users WHERE id = $1',
          [cmd.actorId],
        );
        const { rows: ver } = cmd.versionId
          ? await connections.pool.query<{ created_at: Date }>(
              'SELECT created_at FROM page_versions WHERE id = $1 AND workspace_id = $2',
              [cmd.versionId, ws],
            )
          : { rows: [] as Array<{ created_at: Date }> };
        dc.document!.broadcastStateless(
          statusMessage({
            type: 'restored',
            versionId: cmd.versionId ?? null,
            actorId: cmd.actorId,
            versionCreatedAt: ver[0] ? new Date(ver[0].created_at).toISOString() : null,
            actorName: who[0]?.name ?? '',
          }),
        );
      }
      return { status: 200 as const, body: { docVersion: r.docVersion, affected } };
    } finally {
      await dc.disconnect();
    }
  }

  const tokenOk = (header: string | undefined) => {
    const want = Buffer.from(`Bearer ${config.LIBRO_INTERNAL_TOKEN}`);
    const got = Buffer.from(header ?? '');
    return got.length === want.length && timingSafeEqual(got, want);
  };

  /** 공개 포트: 헬스만. `/internal`은 404 (L7) */
  async function onHttp(req: IncomingMessage, res: ServerResponse) {
    if (
      await handleOpsRequest(req, res, {
        role: 'collab',
        version: o.version,
        conn: connections,
        basePrefixes: config.basePrefixes,
        metricsToken: config.LIBRO_METRICS_TOKEN,
      })
    )
      return;
    json(res, 404, { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다' } });
  }

  /** 내부 포트(127.0.0.1 전용, LIBRO_COLLAB_INTERNAL_PORT): 04 §6.4 내부 명령 */
  async function onInternalHttp(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const m = /^\/internal\/docs\/([0-9a-f-]{36})\/commands$/i.exec(path);
    if (req.method === 'POST' && m) {
      if (!tokenOk(req.headers.authorization))
        return json(res, 401, { error: { code: 'UNAUTHENTICATED', message: '서비스 토큰' } });
      try {
        const body = await readJson(req, 4 * 1024 * 1024);
        const r = await runCommand(m[1]!.toLowerCase(), body);
        return json(res, r.status, r.body);
      } catch (err) {
        logger.warn({ err }, 'collab: 내부 명령 실패');
        return json(res, 400, {
          error: { code: 'VALIDATION_FAILED', message: '명령이 올바르지 않습니다' },
        });
      }
    }
    json(res, 404, { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다' } });
  }
  const internalServer: Server = createServer((req, res) => {
    onInternalHttp(req, res).catch((err) => {
      logger.error({ err }, 'collab internal http failed');
      if (!res.headersSent) json(res, 500, { error: { code: 'INTERNAL', message: '서버 오류' } });
    });
  });

  /** L6 세션 만료·폐기 확인 (60초): 신호를 놓쳐도 끊는다 */
  const sessionTimer = setInterval(() => {
    void (async () => {
      for (const doc of hocuspocus.documents.values())
        for (const conn of doc.getConnections()) {
          const ctx = conn.context as CollabContext | undefined;
          if (ctx?.sessionId && !(await sessions.isActive(ctx.sessionId).catch(() => true)))
            closeConnection(conn, COLLAB_CLOSE.unauthorized, 'session expired');
        }
    })();
  }, o.sessionCheckMs ?? 60_000);
  sessionTimer.unref();

  /** ADM-05 연결 수 기록 만료 연장 (인스턴스가 죽으면 TTL 뒤 빠진다) */
  const connTimer = setInterval(() => {
    const live: Array<{ userId: string; socketId: string; documentName: string }> = [];
    for (const doc of hocuspocus.documents.values())
      for (const c of doc.getConnections()) {
        const ctx = c.context as CollabContext | undefined;
        if (ctx?.userId && ctx.sessionId)
          live.push({ userId: ctx.userId, socketId: c.socketId, documentName: doc.name });
      }
    void connLimiter.refresh(live);
  }, COLLAB_CONN_REFRESH_MS);
  connTimer.unref();

  // ── WebSocket ─────────────────────────────────────────
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.docMaxBytes + 1024 * 1024 });
  const server: Server = createServer((req, res) => {
    onHttp(req, res).catch((err) => {
      logger.error({ err }, 'collab http failed');
      if (!res.headersSent) json(res, 500, { error: { code: 'INTERNAL', message: '서버 오류' } });
    });
  });
  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const reject = (status: number, text: string) => {
      socket.write(`HTTP/1.1 ${status} ${text}\r\n\r\n`);
      socket.destroy();
    };
    const url = new URL(req.url ?? '/', 'http://x');
    if (stripBasePath(url.pathname, config.basePrefixes).path !== '/collab')
      return reject(404, 'Not Found');
    const origin = req.headers.origin;
    const prod = config.NODE_ENV === 'production';
    const ok = origin
      ? config.allowedOrigins.includes(origin) ||
        (!prod && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
      : !prod;
    if (!ok) return reject(403, 'Forbidden');
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === 'string') headers.set(k, v);
      const request = new Request(`http://localhost${url.pathname}${url.search}`, { headers });
      const client = hocuspocus.handleConnection(ws, request);
      ws.on('message', (data: Buffer) => client.handleMessage(new Uint8Array(data)));
      ws.on('pong', () => client.touch());
      ws.on('close', (code, reason) => client.handleClose({ code, reason: reason.toString() }));
      ws.on('error', () => ws.terminate());
    });
  });

  return {
    server,
    internalServer,
    hocuspocus,
    store,
    async start() {
      await subscriber.subscribe(COLLAB_PERM_CHANNEL);
      await subscriber.psubscribe('libro:user:*');
    },
    /** COL-05 테스트: 저장 없이 즉시 끊는다 (프로세스 강제 종료 흉내) */
    async crash() {
      crashed = true;
      for (const t of titleTimers.values()) clearTimeout(t);
      clearInterval(sessionTimer);
      clearInterval(connTimer);
      wss.clients.forEach((c) => c.terminate());
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) =>
        internalServer.listening ? internalServer.close(() => r()) : r(),
      );
      subscriber.disconnect();
      await hocuspocus.hooks('onDestroy', { instance: hocuspocus }).catch(() => {});
    },
    async close() {
      for (const t of titleTimers.values()) clearTimeout(t);
      hocuspocus.flushPendingStores();
      for (const doc of hocuspocus.documents.values())
        for (const c of doc.getConnections()) c.close();
      clearInterval(sessionTimer);
      clearInterval(connTimer);
      wss.clients.forEach((c) => c.terminate());
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) =>
        internalServer.listening ? internalServer.close(() => r()) : r(),
      );
      subscriber.disconnect();
      // Redis 확장 연결 정리
      await hocuspocus.hooks('onDestroy', { instance: hocuspocus }).catch(() => {});
    },
  };
}

/** onAuthenticate 실패 사유 (Hocuspocus가 error.reason을 클라이언트에 보낸다) */
function authError(reason: string) {
  return Object.assign(new Error(reason), { reason });
}

function closeError(code: number, reason: string) {
  return Object.assign(new Error(reason), { code, reason });
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
