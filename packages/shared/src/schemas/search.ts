import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { BreadcrumbItem, PageSummary, VerificationDto } from './page.js';
import { UserRef } from './user.js';

// SRCH-01~04 검색 (04 §8.4, ADR-05). 강조는 HTML이 아니라 오프셋 [start, end) 배열로 준다(XSS 방지)

export const Match = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);
export type Match = z.infer<typeof Match>;

/** GET /search/quick?q=&limit= — 제목만. q가 비면 최근 방문 10개 */
export const QuickSearchQuery = z.object({
  q: z.string().trim().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export type QuickSearchQuery = z.input<typeof QuickSearchQuery>;

export const QuickSearchItem = z.object({
  page: PageSummary,
  /** 상위 경로 (볼 수 없는 상위는 hidden) */
  path: z.array(BreadcrumbItem),
  /** 제목 안 일치 위치 */
  titleMatches: z.array(Match),
});
export type QuickSearchItem = z.infer<typeof QuickSearchItem>;
export const QuickSearchResponse = z.object({ items: z.array(QuickSearchItem) });
export type QuickSearchResponse = z.infer<typeof QuickSearchResponse>;

/** SRCH-02 필터 */
export const SearchFilters = z.object({
  teamspaceIds: z.array(z.uuid()).max(50).optional(),
  /** 만든 사람 */
  authorIds: z.array(z.uuid()).max(50).optional(),
  /** 편집한 사람 */
  editorIds: z.array(z.uuid()).max(50).optional(),
  updated: z
    .union([
      z.enum(['today', '7d', '30d']),
      z.object({ from: IsoDateTime.optional(), to: IsoDateTime.optional() }),
    ])
    .optional(),
  /** page = 페이지·DB, row = DB 행 */
  kinds: z
    .array(z.enum(['page', 'row']))
    .min(1)
    .max(2)
    .optional(),
  titleOnly: z.boolean().optional(),
  verifiedOnly: z.boolean().optional(),
});
export type SearchFilters = z.infer<typeof SearchFilters>;

/** POST /search — q 1~200자 (1글자는 제목만 검색) */
export const SearchBody = z.object({
  q: z.string().trim().min(1).max(200),
  filters: SearchFilters.default({}),
  cursor: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});
export type SearchBody = z.input<typeof SearchBody>;

export const SearchSnippet = z.object({
  /** 이 구절이 있는 블록 (결과를 누르면 이 블록으로 이동, `#b-<blockId>`) */
  blockId: z.string().nullable(),
  /** 'body' | 'comment' | 'db' */
  field: z.enum(['body', 'comment', 'db']),
  text: z.string(),
  /** text 안 일치 위치 */
  matches: z.array(Match),
});
export type SearchSnippet = z.infer<typeof SearchSnippet>;

export const SearchHit = z.object({
  page: PageSummary,
  path: z.array(BreadcrumbItem),
  titleMatches: z.array(Match),
  /** 일치 구절 최대 2개 (앞뒤 문맥 포함) */
  snippets: z.array(SearchSnippet).max(2),
  verified: z.boolean(),
  /** VerificationBadge용 (상태·만료일·modifiedAfter). 검증이 없으면 null */
  verification: VerificationDto.nullable().optional(),
  updatedAt: IsoDateTime,
  updatedBy: UserRef.nullable(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchResponse = z.object({
  items: z.array(SearchHit),
  nextCursor: z.string().nullable(),
  /** 볼 수 있는 결과 수 (최대 1000까지 센다) */
  total: z.number().int().nonnegative(),
  /** total이 근사값인가 (권한 재확인으로 빠진 결과가 있음 → 웹은 "약 N개"로 표시) */
  totalApprox: z.boolean().optional(),
  /** 1글자 검색은 제목만 */
  titleOnlyApplied: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;
