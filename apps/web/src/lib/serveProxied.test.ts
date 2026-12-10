// jsdom 환경이어도 node:http·child_process는 그대로 쓴다(공용 setup이 window를 쓴다)
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// UX-08 B9 프록시(5280 스크립트)를 따로 띄워 확인한다. 가짜 API는 Fastify처럼 큰 본문을 헤더만 보고 413으로 답하고
// 본문을 읽지 않은 채 닫는다(→ RST). 브라우저처럼 Expect 없이 5MB+ PUT을 보내면 502가 아니라 413이 와야 한다
const SCRIPT = resolve(__dirname, '../../scripts/serve-proxied.mjs');
const LIMIT = 5 * 1024 * 1024;

let api: Server;
let proxy: ChildProcess;
let proxyPort = 0;
const received: number[] = [];

const listen = (s: Server) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

beforeAll(async () => {
  api = createServer((req, res) => {
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > LIMIT) {
      res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ error: { code: 'VALIDATION_FAILED' } }));
      req.socket.destroy();
      return;
    }
    let n = 0;
    req.on('data', (c: Buffer) => (n += c.length));
    req.on('end', () => {
      received.push(n);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ n }));
    });
  });
  const apiPort = await listen(api);
  // 빈 포트를 하나 받아 프록시에 준다
  const probe = createServer();
  proxyPort = await listen(probe);
  await new Promise((r) => probe.close(r));
  proxy = spawn(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      LIBRO_PROXIED_PORT: String(proxyPort),
      LIBRO_PROXIED_HOST: '127.0.0.1',
      LIBRO_API_PORT: String(apiPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    proxy.stdout!.on('data', (d: Buffer) => String(d).includes('libro proxied') && resolve());
    proxy.once('exit', (c) => reject(new Error(`proxy exited ${c}`)));
  });
}, 15_000);

afterAll(() => {
  proxy?.kill();
  api?.close();
});

/** 브라우저처럼: Expect 없이 64KB 조각으로 계속 흘려 보낸다 */
function put(size: number) {
  const body = Buffer.alloc(size, 7);
  return new Promise<{ status: number; text: string } | { error: string }>((resolve) => {
    const r = request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        method: 'PUT',
        path: '/code/ports/5280/api/v1/me/avatar',
        headers: { 'content-type': 'image/png', 'content-length': size },
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    r.on('error', (e: NodeJS.ErrnoException) => resolve({ error: e.code ?? e.message }));
    let o = 0;
    const pump = () => {
      while (o < size)
        if (!r.write(body.subarray(o, (o += 65536)))) return void r.once('drain', pump);
      r.end();
    };
    pump();
  });
}

describe('UX-08 프록시(serve-proxied) 큰 본문', () => {
  it('UX-08 B9 5MB 초과 PUT /me/avatar(Expect 없음)는 업스트림의 413을 그대로 전달한다(502 아님)', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await put(LIMIT + 1024 * 1024);
      expect(r).toMatchObject({ status: 413 });
      expect((r as { text: string }).text).toContain('VALIDATION_FAILED');
    }
  }, 20_000);

  it('UX-08 B9 큰 본문도 한도 안이면 끝까지 전달된다', async () => {
    const size = 2 * 1024 * 1024 + 17;
    const r = await put(size);
    expect(r).toMatchObject({ status: 200 });
    expect(received.at(-1)).toBe(size);
    const small = await put(1000);
    expect(small).toMatchObject({ status: 200 });
    expect(received.at(-1)).toBe(1000);
  }, 20_000);
});
