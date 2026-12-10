import type { EventFrame } from '@libro/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffDelay, BANNER_DELAY_MS, RealtimeClient, useRealtime } from './client';

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  frame(f: unknown) {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const WS = '0193b6a0-0000-7000-8000-0000000000ff';
const ev = (seq: number, type = 'notification.created'): EventFrame => ({
  t: 'ev',
  seq,
  type,
  ws: WS,
  at: '2026-12-10T05:01:02Z',
  data: {},
});

function setup() {
  const events: number[] = [];
  const handlers = {
    onEvent: (e: EventFrame) => events.push(e.seq),
    onResync: vi.fn(),
    onRevoked: vi.fn(),
  };
  let tickets = 0;
  const client = new RealtimeClient(handlers, {
    getTicket: async () => `T${++tickets}`,
    createSocket: (url) => new FakeSocket(url) as unknown as WebSocket,
  });
  return { client, events, handlers, last: () => FakeSocket.all.at(-1)! };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe('RT 이벤트 WS 클라이언트', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => vi.useRealTimers());

  it('RT-03 티켓과 커서로 {base}rt에 연결하고 ready면 open', async () => {
    const { client, last } = setup();
    client.start(100);
    await flush();
    expect(last().url).toBe('ws://localhost:3000/rt?ticket=T1&cursor=100');
    last().open();
    last().frame({ t: 'ready', seq: 100 });
    expect(useRealtime.getState().status).toBe('open');
    client.stop();
  });

  it('RT-03 seq 커서: 이미 본 seq는 버리고(멱등) ack를 보낸다', async () => {
    const { client, events, last } = setup();
    client.start(100);
    await flush();
    last().open();
    last().frame(ev(101));
    last().frame(ev(101));
    last().frame(ev(100));
    last().frame(ev(102));
    expect(events).toEqual([101, 102]);
    expect(last().sent).toContainEqual({ t: 'ack', seq: 102 });
    expect(client.lastSeq).toBe(102);
    client.stop();
  });

  it('RT-03 NOTI-01 걸러져 건너뛴 seq(구멍)는 정상: 이벤트를 반영하고, resync_required만 다시 불러온다', async () => {
    const { client, events, handlers, last } = setup();
    client.start(100);
    await flush();
    last().open();
    last().frame(ev(105));
    expect(handlers.onResync).not.toHaveBeenCalled();
    expect(events).toEqual([105]);
    expect(client.lastSeq).toBe(105);
    last().frame({ t: 'resync_required', seq: 900 });
    expect(handlers.onResync).toHaveBeenCalledTimes(1);
    expect(client.lastSeq).toBe(900);
    client.stop();
  });

  it('RT-05 끊기면 백오프로 다시 붙고, 커서 이후부터 받는다. 3초 넘으면 배너', async () => {
    const { client, last } = setup();
    client.start(100);
    await flush();
    last().open();
    last().frame(ev(101));
    last().drop();
    expect(useRealtime.getState().status).toBe('reconnecting');
    expect(useRealtime.getState().banner).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(last().url).toContain('cursor=101');
    last().drop();
    await vi.advanceTimersByTimeAsync(BANNER_DELAY_MS);
    expect(useRealtime.getState().banner).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    last().open();
    last().frame({ t: 'ready', seq: 101 });
    expect(useRealtime.getState().banner).toBe(false);
    client.stop();
  });

  it('RT-05 백오프: 1s → 최대 30s, 지터', () => {
    expect(backoffDelay(0, () => 1)).toBe(1_000);
    expect(backoffDelay(0, () => 0)).toBe(500);
    expect(backoffDelay(3, () => 1)).toBe(8_000);
    expect(backoffDelay(20, () => 1)).toBe(30_000);
  });

  it('RT-06 ping에 pong, 프레임이 끊기면 스스로 끊고 다시 붙는다', async () => {
    const { client, last } = setup();
    client.start(1);
    await flush();
    last().open();
    last().frame({ t: 'hello', connectionId: 'c', ws: WS, heartbeatMs: 1_000 });
    last().frame({ t: 'ping' });
    expect(last().sent).toContainEqual({ t: 'pong' });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(FakeSocket.all.length).toBeGreaterThanOrEqual(2);
    client.stop();
  });

  it('AUTH-03 세션 폐기(4001)면 다시 붙지 않고 로그아웃', async () => {
    const { client, handlers, last } = setup();
    client.start(1);
    await flush();
    last().open();
    last().drop(4001);
    expect(handlers.onRevoked).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('stop 뒤에는 연결을 만들지 않는다(StrictMode 이중 effect)', async () => {
    const { client } = setup();
    client.start(1);
    client.stop();
    await flush();
    expect(FakeSocket.all).toHaveLength(0);
  });

  it('RT-05 COL-03 브라우저 offline이면 heartbeat를 기다리지 않고 바로 "연결 중…", online이면 바로 다시 연결', async () => {
    const { client, last } = setup();
    client.start(100);
    await flush();
    last().open();
    last().frame({ t: 'ready', seq: 100 });
    last().frame(ev(101));
    // 오래 끊겨 백오프가 커진 상태를 흉내: 여러 번 실패
    window.dispatchEvent(new Event('offline'));
    expect(useRealtime.getState()).toMatchObject({ status: 'reconnecting', banner: true });
    expect(FakeSocket.all[0]!.readyState).toBe(3);
    // 오프라인 동안 다시 시도해도 실패(티켓 요청 실패는 setup이 흉내 내지 않으므로 소켓을 끊는다)
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      last().drop();
    }
    const before = FakeSocket.all.length;
    window.dispatchEvent(new Event('online'));
    await flush();
    // 백오프 대기 없이 바로 새 소켓, 커서 이후부터
    expect(FakeSocket.all.length).toBe(before + 1);
    expect(last().url).toContain('cursor=101');
    last().open();
    last().frame({ t: 'ready', seq: 101 });
    expect(useRealtime.getState()).toMatchObject({ status: 'open', banner: false });
    // online 뒤 다시 끊기면 백오프는 처음(1s)부터
    last().drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.all.length).toBe(before + 2);
    client.stop();
    // stop 뒤 네트워크 이벤트는 무시
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(FakeSocket.all.length).toBe(before + 2);
  });
});
