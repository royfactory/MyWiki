import type { SqlQueryable } from '../sql.js';

// SearchProvider (ADR-05, 04 §8.4). MVP: PostgreSQL + pg_bigm (search_docs). 외부 엔진은 나중에 같은 인터페이스로.
// 권한 필터는 서버가 만든 값(visibleClause와 같은 규칙)을 넘긴다. 결과 페이지 ID는 서버가 can()으로 다시 거른다(SRCH-03).

export interface SearchDocument {
  pageId: string;
  workspaceId: string;
  teamspaceId: string | null;
  kind: 'page' | 'database' | 'row';
  title: string;
  bodyText: string;
  blockOffsets: number[];
  blockIds: string[];
  commentText: string;
  dbText: string;
  createdBy: string | null;
  editorIds: string[];
  verified: boolean;
  updatedAt: Date;
  inheritPath: string[];
  boundaryPageId: string | null;
  ownerUserId: string | null;
  deleted: boolean;
}

/** 04 §7.3 목록 권한 필터 값 */
export interface SearchPermFilter {
  userId: string;
  grantPages: string[];
  memberTeamspaces: string[];
  openTeamspaces: string[];
  ownedTeamspaces: string[];
  deletedTeamspaces: string[];
}

export interface SearchQuery {
  workspaceId: string;
  q: string;
  titleOnly: boolean;
  teamspaceIds?: string[] | undefined;
  authorIds?: string[] | undefined;
  editorIds?: string[] | undefined;
  updatedFrom?: Date | undefined;
  updatedTo?: Date | undefined;
  /** page = page·database, row = row */
  kinds?: Array<'page' | 'row'> | undefined;
  verifiedOnly?: boolean | undefined;
  limit: number;
  offset: number;
}

export interface SearchHit {
  pageId: string;
  title: string;
  score: number;
  updatedAt: Date;
}

export interface SearchResult {
  hits: SearchHit[];
  /** 권한 필터 안의 일치 수 (최대 1000까지 센다) */
  total: number;
}

export interface SearchProvider {
  readonly driver: SearchDriver;
  /** 색인 한 건 쓰기 (재구축·외부 엔진). PG는 저장 트랜잭션이 search_docs를 직접 갱신한다 */
  index(doc: SearchDocument): Promise<void>;
  remove(pageId: string): Promise<void>;
  query(params: SearchQuery, perm: SearchPermFilter): Promise<SearchResult>;
}

export type SearchDriver = 'postgres';

/** 같은 세트로만 쓰는 배열 파라미터 리터럴 */
const uuidArr = (ids: readonly string[]) => `{${ids.join(',')}}`;
export const TOTAL_CAP = 1000;

export function createPostgresSearchProvider(db: SqlQueryable): SearchProvider {
  return {
    driver: 'postgres',
    async index(d) {
      await db.query(
        `INSERT INTO search_docs (page_id, workspace_id, teamspace_id, kind, title, body_text, block_offsets, block_ids,
                                  comment_text, db_text, created_by, editor_ids, verified, updated_at, inherit_path,
                                  boundary_page_id, owner_user_id, deleted)
         VALUES ($1, $2, $3, $4, $5, $6, $7::int[], $8::text[], $9, $10, $11, $12::uuid[], $13, $14, $15::uuid[], $16, $17, $18)
         ON CONFLICT (page_id) DO UPDATE SET
           teamspace_id = EXCLUDED.teamspace_id, kind = EXCLUDED.kind, title = EXCLUDED.title, body_text = EXCLUDED.body_text,
           block_offsets = EXCLUDED.block_offsets, block_ids = EXCLUDED.block_ids, comment_text = EXCLUDED.comment_text,
           db_text = EXCLUDED.db_text, created_by = EXCLUDED.created_by, editor_ids = EXCLUDED.editor_ids,
           verified = EXCLUDED.verified, updated_at = EXCLUDED.updated_at, inherit_path = EXCLUDED.inherit_path,
           boundary_page_id = EXCLUDED.boundary_page_id, owner_user_id = EXCLUDED.owner_user_id, deleted = EXCLUDED.deleted`,
        [
          d.pageId,
          d.workspaceId,
          d.teamspaceId,
          d.kind,
          d.title,
          d.bodyText,
          `{${d.blockOffsets.join(',')}}`,
          d.blockIds,
          d.commentText,
          d.dbText,
          d.createdBy,
          uuidArr(d.editorIds),
          d.verified,
          d.updatedAt,
          uuidArr(d.inheritPath),
          d.boundaryPageId,
          d.ownerUserId,
          d.deleted,
        ],
      );
    },
    async remove(pageId) {
      await db.query('UPDATE search_docs SET deleted = true WHERE page_id = $1', [pageId]);
    },
    /**
     * 05 §4.6: 제목 가중치 3(+유사도), 본문 1, DB 텍스트 0.8, 댓글 0.5. 영문 대소문자 무시(ILIKE),
     * 한글·숫자만이면 pg_bigm 색인을 타는 LIKE likequery()
     */
    async query(p, perm) {
      const ci = /[a-z]/i.test(p.q);
      const cmp = ci ? 'ILIKE' : 'LIKE';
      const values: unknown[] = [p.workspaceId, p.q, p.titleOnly];
      const v = (x: unknown) => {
        values.push(x);
        return `$${values.length}`;
      };
      const pat = ci
        ? `'%' || replace(replace(replace($2, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`
        : 'likequery($2)';
      const where: string[] = [
        's.workspace_id = $1',
        'NOT s.deleted',
        `(s.title ${cmp} ${pat} OR (NOT $3 AND (s.body_text ${cmp} ${pat} OR s.comment_text ${cmp} ${pat} OR s.db_text ${cmp} ${pat})))`,
        // 권한 (visibleClause와 같은 규칙)
        `NOT (s.teamspace_id IS NOT NULL AND s.teamspace_id = ANY(${v(uuidArr(perm.deletedTeamspaces))}::uuid[]))`,
        `(s.inherit_path && ${v(uuidArr(perm.grantPages))}::uuid[]
          OR (s.boundary_page_id IS NULL AND s.teamspace_id = ANY(${v(uuidArr([...perm.memberTeamspaces, ...perm.openTeamspaces]))}::uuid[]))
          OR s.teamspace_id = ANY(${v(uuidArr(perm.ownedTeamspaces))}::uuid[])
          OR (s.owner_user_id = ${v(perm.userId)}::uuid AND s.teamspace_id IS NULL AND s.boundary_page_id IS NULL))`,
      ];
      if (p.teamspaceIds?.length)
        where.push(`s.teamspace_id = ANY(${v(uuidArr(p.teamspaceIds))}::uuid[])`);
      if (p.authorIds?.length) where.push(`s.created_by = ANY(${v(uuidArr(p.authorIds))}::uuid[])`);
      if (p.editorIds?.length) where.push(`s.editor_ids && ${v(uuidArr(p.editorIds))}::uuid[]`);
      if (p.updatedFrom) where.push(`s.updated_at >= ${v(p.updatedFrom)}`);
      if (p.updatedTo) where.push(`s.updated_at <= ${v(p.updatedTo)}`);
      if (p.kinds?.length === 1)
        where.push(p.kinds[0] === 'row' ? `s.kind = 'row'` : `s.kind <> 'row'`);
      if (p.verifiedOnly) where.push('s.verified');
      const score = `(CASE WHEN s.title ${cmp} ${pat} THEN 3 + bigm_similarity(s.title, $2) ELSE 0 END)
        + (CASE WHEN NOT $3 AND s.body_text ${cmp} ${pat} THEN 1 ELSE 0 END)
        + (CASE WHEN NOT $3 AND s.db_text ${cmp} ${pat} THEN 0.8 ELSE 0 END)
        + (CASE WHEN NOT $3 AND s.comment_text ${cmp} ${pat} THEN 0.5 ELSE 0 END)`;
      const sqlText = `
        WITH m AS (SELECT s.page_id, s.title, s.updated_at, ${score} AS score FROM search_docs s WHERE ${where.join(' AND ')} LIMIT ${TOTAL_CAP})
        SELECT page_id, title, updated_at, score, count(*) OVER () AS total FROM m
         ORDER BY score DESC, updated_at DESC, page_id LIMIT ${v(p.limit)} OFFSET ${v(p.offset)}`;
      const { rows } = await db.query<{
        page_id: string;
        title: string;
        updated_at: Date;
        score: number;
        total: string;
      }>(sqlText, values);
      return {
        hits: rows.map((r) => ({
          pageId: r.page_id,
          title: r.title,
          score: Number(r.score),
          updatedAt: new Date(r.updated_at),
        })),
        total: rows.length ? Number(rows[0]!.total) : 0,
      };
    },
  };
}
