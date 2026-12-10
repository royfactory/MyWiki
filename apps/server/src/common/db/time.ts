/** db.execute(raw SQL)는 timestamptz를 문자열로 돌려준다 (drizzle node-postgres). Date·문자열 모두 받아 ISO로 */
export const iso = (v: Date | string): string => new Date(v).toISOString();
export const isoOrNull = (v: Date | string | null | undefined): string | null =>
  v ? new Date(v).toISOString() : null;
export const ms = (v: Date | string): number => new Date(v).getTime();
