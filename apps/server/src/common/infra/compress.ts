import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

// QA3 NFR-01: API JSON 응답 압축 (의존성 없이 onSend). 300블록 페이지의 GET /pages/:id contentJson 같은 큰 응답이
// 대상이다. 5280 프록시(serve-proxied.mjs)는 요청·응답 헤더와 바이트를 그대로 넘기므로 압축이 유지된다.
// - 1KB 미만·이미 인코딩된 응답·스트림·바이너리(파일·CSV)는 그대로
// - 인증 경로(/auth/)는 압축하지 않는다 (토큰이 담긴 응답, BREACH류 길이 관찰 방지)

const br = promisify(brotliCompress);
const gz = promisify(gzip);
export const COMPRESS_MIN_BYTES = 1024;

export function pickEncoding(accept: string | string[] | undefined): 'br' | 'gzip' | null {
  const v = (Array.isArray(accept) ? accept.join(',') : (accept ?? '')).toLowerCase();
  const allowed = (name: string) =>
    v.split(',').some((part) => {
      const [enc, ...params] = part.trim().split(';');
      if (enc!.trim() !== name) return false;
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return !q || Number(q.slice(2)) > 0;
    });
  if (allowed('br')) return 'br';
  if (allowed('gzip')) return 'gzip';
  return null;
}

async function compressPayload(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (req.method === 'HEAD' || reply.statusCode === 204 || reply.statusCode === 304) return payload;
  if (reply.hasHeader('content-encoding')) return payload;
  if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
  const type = String(reply.getHeader('content-type') ?? '');
  if (!/^application\/(json|problem\+json)/i.test(type)) return payload;
  if (/\/auth\//.test(req.url)) return payload;
  const buf = typeof payload === 'string' ? Buffer.from(payload) : payload;
  if (buf.byteLength < COMPRESS_MIN_BYTES) return payload;
  const enc = pickEncoding(req.headers['accept-encoding']);
  reply.header('vary', 'accept-encoding');
  if (!enc) return payload;
  const out =
    enc === 'br'
      ? await br(buf, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 4,
            [constants.BROTLI_PARAM_SIZE_HINT]: buf.byteLength,
          },
        })
      : await gz(buf, { level: 6 });
  reply.header('content-encoding', enc);
  reply.removeHeader('content-length');
  return out;
}

export function installCompression(fastify: FastifyInstance) {
  fastify.addHook('onSend', async (req, reply, payload) => compressPayload(req, reply, payload));
}
