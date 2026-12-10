/** Postgres 오류 코드 (drizzle은 원래 오류를 cause에 담는다) */
export function pgErrorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}
export const PG_UNIQUE_VIOLATION = '23505';
