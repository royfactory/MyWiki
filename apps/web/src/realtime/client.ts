import {
  RealtimeTicketResponse,
  RT_CLOSE,
  ServerFrame,
  type ClientFrame,
  type EventFrame,
} from '@libro/shared';
import { create } from 'zustand';
import { api } from '../api/client';
import { wsUrl } from '../lib/basePath';
import { onNetworkChange } from '../lib/network';

// 이벤트 WebSocket 클라이언트 (04 §10, RT-01~06)
// 티켓(POST /rt/tickets) → WSS {base}rt?ticket=&cursor= → 재전송 → ready → 실시간
// - seq 커서: 이미 본 seq 이하는 버린다(멱등). seq는 워크스페이스 전체 순번이고 Gateway가 받는 사람 권한으로
//   거른 뒤 순서대로 보낸다(구멍은 Gateway가 DB에서 메운다) → 건너뛴 번호는 정상이다. 다시 불러오기는 resync_required만
//   (QA2 N1: 구멍을 resync로 보면 그 이벤트를 버리고 캐시 전체를 무효화해 알림 수가 실시간으로 붙지 않았다)
// - 끊기면 지수 백오프(1s → 30s, 지터). 끊긴 지 3초가 넘으면 "연결 중…" 배너(RT-05)
// - 브라우저 offline이면 바로 끊고 "연결 중…"(heartbeat를 기다리지 않는다), online이면 백오프를 처음부터 다시 바로 연결
// - heartbeat: 서버 ping에 pong. 아무 프레임도 heartbeat×2+5초 동안 없으면 끊고 다시 붙는다(RT-06)

export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'reconnecting';

export const useRealtime = create<{ status: RealtimeStatus; banner: boolean }>(() => ({
  status: 'idle',
  banner: false,
}));

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
export const BANNER_DELAY_MS = 3_000;
const DEFAULT_HEARTBEAT_MS = 30_000;

/** 시도 n(0부터)의 대기: min(30s, 1s·2^n)의 절반 ~ 전체 (지터) */
export function backoffDelay(attempt: number, random = Math.random): number {
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
  return Math.round(cap / 2 + random() * (cap / 2));
}

export interface RealtimeHandlers {
  onEvent: (ev: EventFrame) => void;
  /** 간격이 커서 다시 불러와야 함(resync_required) 또는 seq 구멍 */
  onResync: () => void;
  /** 세션 폐기(4001) → 로그아웃 */
  onRevoked: () => void;
  /** 휘발성 프레임 (db.cell_focus 등, seq 없음) */
  onEphemeral?: (f: { type: string; data: unknown }) => void;
}

export interface RealtimeDeps {
  getTicket?: () => Promise<string>;
  createSocket?: (url: string) => WebSocket;
}

export class RealtimeClient {
  private ws: WebSocket | null = null;
  private cursor = 0;
  private attempt = 0;
  private stopped = true;
  private gen = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private bannerTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private heartbeatMs = DEFAULT_HEARTBEAT_MS;
  private pages: string[] = [];
  private offNetwork: (() => void) | undefined;
  private readonly getTicket: () => Promise<string>;
  private readonly createSocket: (url: string) => WebSocket;

  constructor(
    private readonly handlers: RealtimeHandlers,
    deps: RealtimeDeps = {},
  ) {
    this.getTicket =
      deps.getTicket ??
      (async () => RealtimeTicketResponse.parse(await api('POST', '/rt/tickets')).ticket);
    this.createSocket = deps.createSocket ?? ((url) => new WebSocket(url));
  }

  get lastSeq() {
    return this.cursor;
  }

  start(cursor: number) {
    if (!this.stopped) return;
    this.stopped = false;
    this.cursor = Math.max(this.cursor, cursor);
    this.attempt = 0;
    this.offNetwork = onNetworkChange((online) => (online ? this.onOnline() : this.onOffline()));
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.offNetwork?.();
    this.offNetwork = undefined;
    this.gen += 1;
    clearTimeout(this.retryTimer);
    clearTimeout(this.watchdog);
    this.clearBanner();
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    useRealtime.setState({ status: 'idle', banner: false });
  }

  /** 열린 페이지 구독 (댓글·DB 세부 이벤트). 다시 연결되면 다시 보낸다 */
  setPages(pageIds: string[]) {
    this.pages = pageIds.slice(0, 50);
    this.send({ t: 'sub', pages: this.pages });
  }

  /** 휘발성 프레임 보내기 (EPHEMERAL_TYPES만 서버가 받는다). 연결이 없으면 버린다 */
  sendEphemeral(type: string, data: unknown) {
    this.send({ t: 'eph', type, data });
  }

  private send(f: ClientFrame) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(f));
  }

  private async connect() {
    if (this.stopped) return;
    const gen = ++this.gen;
    useRealtime.setState({ status: this.attempt > 0 ? 'reconnecting' : 'connecting' });
    let ticket: string;
    try {
      ticket = await this.getTicket();
    } catch {
      if (gen === this.gen) this.scheduleReconnect();
      return;
    }
    if (this.stopped || gen !== this.gen) return;
    const ws = this.createSocket(wsUrl('rt', { ticket, cursor: this.cursor }));
    this.ws = ws;
    ws.onmessage = (m) => {
      if (this.ws !== ws) return;
      this.kick();
      let frame: ServerFrame;
      try {
        frame = ServerFrame.parse(JSON.parse(String(m.data)));
      } catch {
        return; // 모르는 프레임은 버린다
      }
      this.onFrame(frame);
    };
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.kick();
      if (this.pages.length) this.send({ t: 'sub', pages: this.pages });
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      clearTimeout(this.watchdog);
      if (this.stopped) return;
      if (ev.code === RT_CLOSE.sessionRevoked) {
        this.stop();
        this.handlers.onRevoked();
        return;
      }
      if (ev.code === RT_CLOSE.tooManyConnections) {
        // 다른 탭과 서로 끊는 루프가 되지 않게 자동으로 다시 붙지 않는다
        this.stop();
        return;
      }
      this.scheduleReconnect(
        ev.code === RT_CLOSE.serviceRestart ? Math.random() * 5_000 : undefined,
      );
    };
  }

  private onFrame(f: ServerFrame) {
    switch (f.t) {
      case 'hello':
        this.heartbeatMs = f.heartbeatMs || DEFAULT_HEARTBEAT_MS;
        this.kick();
        return;
      case 'ready':
        this.attempt = 0;
        this.clearBanner();
        useRealtime.setState({ status: 'open', banner: false });
        return;
      case 'ping':
        this.send({ t: 'pong' });
        return;
      case 'eph':
        this.handlers.onEphemeral?.({ type: f.type, data: f.data });
        return;
      case 'resync_required':
        this.cursor = f.seq;
        this.handlers.onResync();
        return;
      case 'ev': {
        if (f.seq <= this.cursor) return; // 이미 반영(멱등)
        this.cursor = f.seq;
        this.handlers.onEvent(f);
        this.send({ t: 'ack', seq: f.seq });
        return;
      }
      default:
        return;
    }
  }

  /** 브라우저가 오프라인: 소켓을 바로 버리고(닫힘 이벤트를 기다리지 않는다) 재연결 대기 + 배너 */
  private onOffline() {
    if (this.stopped) return;
    this.gen += 1; // 진행 중인 티켓 요청·연결은 버린다
    clearTimeout(this.watchdog);
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    this.clearBanner();
    useRealtime.setState({ status: 'reconnecting', banner: true });
    // online 이벤트를 놓쳐도 백오프로는 계속 다시 시도한다
    this.scheduleReconnect();
  }

  /** 다시 온라인: 백오프를 처음부터, 기다리지 않고 바로 연결 */
  private onOnline() {
    if (this.stopped || this.ws?.readyState === 1) return;
    clearTimeout(this.retryTimer);
    this.attempt = 0; // 실패하면 1s부터 다시 (배너는 ready까지 그대로)
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    void this.connect();
  }

  /** heartbeat 감시: 프레임이 올 때마다 다시 잰다 */
  private kick() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.ws?.close(4000), this.heartbeatMs * 2 + 5_000);
  }

  private scheduleReconnect(delay?: number) {
    if (this.stopped) return;
    useRealtime.setState({ status: 'reconnecting' });
    this.armBanner();
    const wait = delay ?? backoffDelay(this.attempt);
    this.attempt += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.connect(), wait);
  }

  private armBanner() {
    if (this.bannerTimer !== undefined || useRealtime.getState().banner) return;
    this.bannerTimer = setTimeout(() => {
      this.bannerTimer = undefined;
      if (!this.stopped && useRealtime.getState().status !== 'open')
        useRealtime.setState({ banner: true });
    }, BANNER_DELAY_MS);
  }

  private clearBanner() {
    clearTimeout(this.bannerTimer);
    this.bannerTimer = undefined;
  }
}
