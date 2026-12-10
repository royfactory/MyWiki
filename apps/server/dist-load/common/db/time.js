/** db.execute(raw SQL)는 timestamptz를 문자열로 돌려준다 (drizzle node-postgres). Date·문자열 모두 받아 ISO로 */
export const iso = (v) => new Date(v).toISOString();
export const isoOrNull = (v) => v ? new Date(v).toISOString() : null;
export const ms = (v) => new Date(v).getTime();
//# sourceMappingURL=time.js.map