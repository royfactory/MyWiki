import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { BASE_URL, ORIGIN, type Session } from './api';

// Node 쪽 실시간 클라이언트 (이벤트 WS, 공동 편집). base path 프록시를 거친다(UX-08)
export const WS_BASE = BASE_URL.replace(/^http/, 'ws');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(
  pred: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  label = 'condition',
) {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`${label} timeout`);
    await sleep(25);
  }
}

/** Origin 헤더를 붙이는 WebSocket (서버가 WS Origin을 검사한다) */
class OriginWS extends WebSocket {
  constructor(url: string, protocols?: string | string[]) {
    super(url, protocols, { origin: ORIGIN });
  }
}

export interface RtClient {
  frames: any[];
  events: any[];
  closed: { code: number; reason: string } | null;
  ws: WebSocket;
  close: () => void;
}

/** 이벤트 연결: 티켓 → {base}rt?ticket=&cursor= */
export async function openRt(
  s: Session,
  cursor?: number,
  readyTimeoutMs = 8_000,
): Promise<RtClient> {
  const t = await s.call('POST', '/rt/tickets', {});
  if (t.status !== 200 && t.status !== 201)
    throw new Error(`rt ticket ${t.status} ${JSON.stringify(t.body)}`);
  const qs = new URLSearchParams({ ticket: t.body.ticket });
  if (cursor !== undefined) qs.set('cursor', String(cursor));
  const ws = new WebSocket(`${WS_BASE}rt?${qs}`, { origin: ORIGIN });
  const c: RtClient = { frames: [], events: [], closed: null, ws, close: () => ws.close() };
  ws.on('message', (m) => {
    const f = JSON.parse(String(m));
    c.frames.push(f);
    if (f.t === 'ev') c.events.push(f);
    if (f.t === 'ping') ws.send(JSON.stringify({ t: 'pong' }));
  });
  ws.on('close', (code, reason) => (c.closed = { code, reason: String(reason) }));
  try {
    await until(
      () => c.frames.some((f) => f.t === 'ready') || c.closed !== null,
      readyTimeoutMs,
      'rt ready',
    );
  } catch (e) {
    throw new Error(
      `rt ready timeout: readyState=${ws.readyState} frames=${JSON.stringify(c.frames).slice(0, 300)} closed=${JSON.stringify(c.closed)}`,
      { cause: e },
    );
  }
  return c;
}

export interface DocClient {
  provider: HocuspocusProvider;
  doc: Y.Doc;
  readOnly: boolean;
  stateless: any[];
  authFailed: string | null;
  closed: { code: number; reason: string } | null;
  destroy: () => void;
}

export async function collabTicket(s: Session, pageId: string) {
  return s.call('POST', '/collab/tickets', { pageId });
}

export async function openDoc(
  s: Session,
  pageId: string,
  opts: { waitSync?: boolean; ticket?: string; documentName?: string } = {},
): Promise<DocClient> {
  let ticket = opts.ticket;
  let documentName = opts.documentName ?? `page:${pageId}`;
  let readOnly = false;
  if (!ticket) {
    const t = await collabTicket(s, pageId);
    if (t.status !== 200 && t.status !== 201) throw new Error(`collab ticket ${t.status}`);
    ticket = t.body.ticket;
    documentName = t.body.documentName;
    readOnly = t.body.readOnly;
  }
  const doc = new Y.Doc();
  const c: DocClient = {
    provider: null as unknown as HocuspocusProvider,
    doc,
    readOnly,
    stateless: [],
    authFailed: null,
    closed: null,
    destroy: () => c.provider.destroy(),
  };
  c.provider = new HocuspocusProvider({
    url: `${WS_BASE}collab`,
    name: documentName,
    token: ticket!,
    document: doc,
    WebSocketPolyfill: OriginWS,
    onStateless: ({ payload }: { payload: string }) => {
      try {
        c.stateless.push(JSON.parse(payload));
      } catch {
        c.stateless.push(payload);
      }
    },
    onAuthenticationFailed: ({ reason }: { reason: string }) => (c.authFailed = reason),
    onClose: ({ event }: { event: { reason?: string; code: number } }) =>
      (c.closed = { code: event.code, reason: String(event.reason ?? '') }),
  } as any);
  if (opts.waitSync !== false) {
    await until(
      () => {
        if (c.authFailed) throw new Error(`auth failed: ${c.authFailed}`);
        return c.provider.isSynced;
      },
      8_000,
      'collab sync',
    );
  }
  return c;
}

/** 본문 n번째 블록 끝에 글자를 넣는다 */
export function typeInto(doc: Y.Doc, text: string, block = 0) {
  const frag = doc.getXmlFragment('default');
  const el = frag.get(block) as Y.XmlElement;
  let t = el.get(0) as Y.XmlText | undefined;
  if (!t || !(t instanceof Y.XmlText)) {
    t = new Y.XmlText();
    el.insert(0, [t]);
  }
  t.insert(t.length, text);
}
export const fragText = (doc: Y.Doc) => doc.getXmlFragment('default').toString();
