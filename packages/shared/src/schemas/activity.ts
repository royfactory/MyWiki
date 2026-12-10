import { z } from 'zod';
import { GrantSubjectType, PageRole } from '../permission/roles.js';
import { CursorQuery, IsoDateTime, cursorPage } from './common.js';
import { UserRef } from './user.js';

// VRF-01 페이지 활동 기록: GET /pages/:id/activity?cursor=&limit= (page.read) → PageActivityResponse (최신순)
// 원천은 audit_logs (target = 그 페이지). 볼 수 없는 정보(숨은 상위·다른 페이지 제목)는 data에서 뺀다.

/** 활동 종류 (화면 문구 키 `activity.<action>`) */
export const PAGE_ACTIVITY_ACTIONS = [
  'page.verified',
  'page.unverified',
  'page.locked',
  'page.unlocked',
  /** 이동 (팀스페이스를 넘으면 data.acrossTeamspaces = true) */
  'page.moved',
  'page.inherit_changed',
  'page.grant_added',
  'page.grant_changed',
  'page.grant_removed',
  /** 버전 복원 (data.versionId) */
  'page.version_restored',
  'page.trashed',
  'page.restored',
  'page.imported',
  'page.exported',
  /** DB-08 CSV 가져오기 (DB 페이지) */
  'db.csv_imported',
] as const;
export const PageActivityAction = z.enum(PAGE_ACTIVITY_ACTIONS);
export type PageActivityAction = z.infer<typeof PageActivityAction>;

/** 이동 전·후 위치. hidden = 내가 볼 수 없는 상위(제목·ID 없음). parentId null·hidden false = 맨 위(팀스페이스·개인 공간 루트) */
export const PageActivityPlace = z.object({
  parentId: z.uuid().nullable(),
  title: z.string().nullable(),
  hidden: z.boolean(),
});
export type PageActivityPlace = z.infer<typeof PageActivityPlace>;

/** 종류별로 쓰는 필드만 온다 (나머지는 없음) */
export const PageActivityData = z.object({
  /** grant_added·grant_changed(바뀐 뒤)·grant_removed(지우기 전) 역할 */
  role: PageRole.optional(),
  /** grant_changed 바뀌기 전 역할 */
  fromRole: PageRole.optional(),
  /** grant_*: 대상 (workspace면 id = 워크스페이스, name = null) */
  subject: z
    .object({ type: GrantSubjectType, id: z.uuid(), name: z.string().nullable() })
    .optional(),
  /** inherit_changed: 바뀐 뒤 값 · 끌 때 복사한 부여 수 */
  inherit: z.boolean().optional(),
  copied: z.number().int().optional(),
  /** verified: 검토 주기(개월) */
  months: z.number().int().optional(),
  /** imported·exported·csv_imported: markdown | docx | confluence | pdf | csv */
  kind: z.string().optional(),
  /** imported(기존 페이지에 넣기): append | replace */
  mode: z.string().optional(),
  retry: z.boolean().optional(),
  /** csv_imported: 행 수 · moved: 함께 옮긴 하위 포함 수 · trashed: 하위 포함 수 */
  count: z.number().int().optional(),
  /** version_restored */
  versionId: z.uuid().optional(),
  /** moved */
  from: PageActivityPlace.optional(),
  to: PageActivityPlace.optional(),
  acrossTeamspaces: z.boolean().optional(),
});
export type PageActivityData = z.infer<typeof PageActivityData>;

export const PageActivityItem = z.object({
  id: z.uuid(),
  action: PageActivityAction,
  /** 지워진 사용자·시스템이면 null */
  actor: UserRef.nullable(),
  createdAt: IsoDateTime,
  data: PageActivityData,
});
export type PageActivityItem = z.infer<typeof PageActivityItem>;

export const PageActivityQuery = CursorQuery;
export type PageActivityQuery = z.input<typeof PageActivityQuery>;
export const PageActivityResponse = cursorPage(PageActivityItem);
export type PageActivityResponse = z.infer<typeof PageActivityResponse>;
