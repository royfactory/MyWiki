import { z } from 'zod';
import type { ErrorCode } from '../errors/codes.js';
import { LIMITS } from '../constants/limits.js';

export const Uuid = z.uuid();
export const IsoDateTime = z.iso.datetime({ offset: true });

/** 04 §9.1 오류 응답 */
export const ErrorResponse = z.object({
  error: z.object({
    code: z.string() as z.ZodType<ErrorCode | (string & {})>,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/** 04 §9.1 커서 페이지 요청 `?cursor=&limit=` (최대 200) */
export const CursorQuery = z.object({
  cursor: z.string().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageSizeMax).default(LIMITS.pageSizeDefault),
});
export type CursorQuery = z.infer<typeof CursorQuery>;

/** 커서 페이지 응답. nextCursor가 null이면 마지막 페이지 */
export const cursorPage = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
export type CursorPage<T> = { items: T[]; nextCursor: string | null };

/** 이벤트를 만드는 쓰기 응답에 붙는 seq (04 §9.1) */
export const WithSeq = z.object({ seq: z.number().int().nonnegative().nullable() });
