/** pg.Pool과 같은 모양의 최소 인터페이스 (providers는 @libro/db에 의존하지 않는다, 07 §2) */
export interface SqlQueryable {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}
