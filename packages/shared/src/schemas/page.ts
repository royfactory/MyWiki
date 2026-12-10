import { z } from 'zod';
import { PAGE_ACTIONS, type PageAction } from '../permission/actions.js';
import { PageRole } from '../permission/roles.js';
import { IsoDateTime } from './common.js';
import { UserRef } from './user.js';

// PAGE-01~06 페이지 계약 (04 §9.2). 제목·본문은 공동 편집(collab)으로만 바꾼다 — REST PATCH에는 title이 없다.

/** pages.icon (05 §3.3) */
export const PageIcon = z.discriminatedUnion('type', [
  z.object({ type: z.literal('emoji'), value: z.string().min(1).max(16) }),
  z.object({ type: z.literal('file'), fileId: z.uuid() }),
]);
export type PageIcon = z.infer<typeof PageIcon>;

/** pages.cover. offsetY = 세로 위치(%) */
export const PageCover = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file'), fileId: z.uuid(), offsetY: z.number().min(0).max(100) }),
  z.object({ type: z.literal('preset'), id: z.string().regex(/^[a-z0-9-]{1,64}$/) }),
]);
export type PageCover = z.infer<typeof PageCover>;

export const PAGE_KINDS = ['page', 'database', 'row'] as const;
export const PageKind = z.enum(PAGE_KINDS);
export type PageKind = z.infer<typeof PageKind>;

/** 페이지 글꼴 (UX-07) */
export const PAGE_FONTS = ['default', 'serif', 'mono'] as const;
export const PageFont = z.enum(PAGE_FONTS);
export type PageFont = z.infer<typeof PageFont>;

/** PAGE-02 제목 최대 200자 (빈 제목은 화면에서 "제목 없음") */
export const PAGE_TITLE_MAX = 200;
export const PageTitle = z.string().trim().max(PAGE_TITLE_MAX);

export const PageActionEnum = z.enum(Object.keys(PAGE_ACTIONS) as [PageAction, ...PageAction[]]);

/**
 * 페이지 위치: 부모 페이지 아래 | 팀스페이스 최상위 | 내 개인 공간 최상위. 셋 중 정확히 하나.
 * 생성·이동·복제·이동 미리보기가 같이 쓴다
 */
export const PageLocationFields = z.object({
  parentId: z.uuid().optional(),
  teamspaceId: z.uuid().optional(),
  private: z.literal(true).optional(),
});
const exactlyOne = (v: { parentId?: string; teamspaceId?: string; private?: true }) =>
  [v.parentId !== undefined, v.teamspaceId !== undefined, v.private === true].filter(Boolean)
    .length === 1;
const LOCATION_MSG = 'parentId, teamspaceId, private 중 하나만 지정합니다';
export const PageLocation = PageLocationFields.refine(exactlyOne, LOCATION_MSG);
export type PageLocation = z.infer<typeof PageLocation>;

/** 형제 사이 위치: afterId 바로 뒤 / beforeId 바로 앞 (없으면 맨 끝) */
const SiblingPosition = z.object({ afterId: z.uuid().optional(), beforeId: z.uuid().optional() });
const onePosition = (v: { afterId?: string; beforeId?: string }) => !(v.afterId && v.beforeId);

/** 이벤트·응답에 쓰는 실제 위치 (서버가 채운다) */
export const PagePlacement = z.object({
  parentId: z.uuid().nullable(),
  teamspaceId: z.uuid().nullable(),
  /** 개인 공간이면 주인 */
  ownerUserId: z.uuid().nullable(),
});
export type PagePlacement = z.infer<typeof PagePlacement>;

// ── 트리 (PAGE-03) ──────────────────────────────────────

/** 사이드바 트리 항목 */
export const TreeItem = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  teamspaceId: z.uuid().nullable(),
  title: z.string(),
  icon: PageIcon.nullable(),
  /** 트리에는 page·database만 (row·인라인 DB는 나오지 않는다) */
  kind: z.enum(['page', 'database']),
  sortKey: z.string(),
  /** 내가 볼 수 있는 자식이 있는가 */
  hasChildren: z.boolean(),
  /** false = 상위 권한을 상속하지 않는 제한 페이지 (자물쇠 표시, PERM-03) */
  inherit: z.boolean(),
  /** 잠긴 페이지 (PAGE-05) */
  locked: z.boolean(),
});
export type TreeItem = z.infer<typeof TreeItem>;

/**
 * 이벤트에 싣는 트리 항목. hasChildren은 받는 사람마다 다르므로 싣지 않는다
 * (클라이언트는 기존 값을 유지하거나 펼칠 때 다시 불러온다)
 */
export const TreeItemEvent = TreeItem.omit({ hasChildren: true });
export type TreeItemEvent = z.infer<typeof TreeItemEvent>;

/** GET /teamspaces/:id/tree?parentId= · GET /private/tree?parentId= (한 번에 최대 200, 더 보기는 cursor) */
export const TreeQuery = z.object({
  parentId: z.uuid().optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});
export type TreeQuery = z.infer<typeof TreeQuery>;

export const TreeResponse = z.object({
  items: z.array(TreeItem),
  nextCursor: z.string().nullable(),
});
export type TreeResponse = z.infer<typeof TreeResponse>;

/** GET /shared-with-me: 볼 수 없는 부모 아래의 볼 수 있는 페이지 (PAGE-03), 개인 공간 공유 포함 */
export const SharedWithMeItem = TreeItem.extend({
  /** 팀스페이스 이름 (볼 수 있을 때만, 개인 공간 공유면 null) */
  teamspaceName: z.string().nullable(),
  /** 공유한 개인 공간 주인 (개인 공간이면) */
  owner: UserRef.nullable(),
});
export type SharedWithMeItem = z.infer<typeof SharedWithMeItem>;
export const SharedWithMeResponse = z.object({
  items: z.array(SharedWithMeItem),
  nextCursor: z.string().nullable(),
});
export type SharedWithMeResponse = z.infer<typeof SharedWithMeResponse>;

// ── 이동 경로 (PAGE-06) ──────────────────────────────────

/** 볼 수 없는 상위는 제목 없이 `{hidden:true}` (연속된 것은 하나로 합친다) */
export const BreadcrumbItem = z.discriminatedUnion('hidden', [
  z.object({ hidden: z.literal(true) }),
  z.object({
    hidden: z.literal(false),
    id: z.uuid(),
    title: z.string(),
    icon: PageIcon.nullable(),
    kind: PageKind,
  }),
]);
export type BreadcrumbItem = z.infer<typeof BreadcrumbItem>;

export const BreadcrumbRoot = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('teamspace'),
    id: z.uuid(),
    name: z.string(),
    icon: z.string().nullable(),
  }),
  z.object({ type: z.literal('private') }),
  /** 팀스페이스를 볼 수 없는 공유받은 페이지 */
  z.object({ type: z.literal('shared') }),
]);
export type BreadcrumbRoot = z.infer<typeof BreadcrumbRoot>;

/** GET /pages/:id/breadcrumb. items = 최상위 → 현재 페이지(마지막) */
export const Breadcrumb = z.object({ root: BreadcrumbRoot, items: z.array(BreadcrumbItem) });
export type Breadcrumb = z.infer<typeof Breadcrumb>;

// ── 페이지 ──────────────────────────────────────────────

/** VRF 검증 상태 (M3에서 채운다, 그 전에는 null) */
export const VerificationDto = z.object({
  status: z.enum(['verified', 'expiring', 'expired']),
  verifiedBy: UserRef.nullable(),
  verifiedAt: IsoDateTime,
  expiresAt: IsoDateTime.nullable(),
  modifiedAfter: z.boolean(),
});
export type VerificationDto = z.infer<typeof VerificationDto>;

/** 왜 편집할 수 없는가 (UI 안내용). null = 편집 가능 */
export const ReadOnlyReason = z.enum(['role', 'locked', 'archived']).nullable();

/** 페이지 메타데이터 (본문 제외) */
export const PageMeta = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  teamspaceId: z.uuid().nullable(),
  ownerUserId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
  kind: PageKind,
  databaseId: z.uuid().nullable(),
  title: z.string(),
  icon: PageIcon.nullable(),
  cover: PageCover.nullable(),
  fullWidth: z.boolean(),
  smallText: z.boolean(),
  font: PageFont,
  inherit: z.boolean(),
  locked: z.object({ at: IsoDateTime, by: UserRef.nullable() }).nullable(),
  /** 내 유효 역할 (03 §20) */
  myRole: PageRole,
  /** 내가 할 수 있는 페이지 액션 (서버 can() 결과, UI 활성화용) */
  allowedActions: z.array(PageActionEnum),
  readOnlyReason: ReadOnlyReason,
  /** NOTI-02 내가 팔로우 중인가 (M2에서 추가, 없으면 false로 본다) */
  following: z.boolean().optional(),
  createdAt: IsoDateTime,
  createdBy: UserRef.nullable(),
  updatedAt: IsoDateTime,
  updatedBy: UserRef.nullable(),
});
export type PageMeta = z.infer<typeof PageMeta>;

/** GET /pages/:id (04 §8.2): 메타 + 이동 경로 + 첫 화면용 contentJson(읽기 전용) + 검증 */
export const PageDto = PageMeta.extend({
  breadcrumb: Breadcrumb,
  /** ProseMirror JSON (정화된 파생값). 편집은 collab 연결 후 Yjs로 */
  contentJson: z.looseObject({ type: z.literal('doc') }),
  docVersion: z.number().int().nonnegative(),
  verification: VerificationDto.nullable(),
});
export type PageDto = z.infer<typeof PageDto>;

/**
 * POST /pages (PAGE-01). 위치는 parentId | teamspaceId | private 중 하나.
 * id: 낙관적 생성용 클라이언트 UUIDv7(선택). `Idempotency-Key` 헤더로 재시도해도 한 번만 만든다
 */
export const CreatePageBody = PageLocationFields.extend({
  id: z.uuid().optional(),
  title: PageTitle.optional(),
  icon: PageIcon.optional(),
  templateId: z.uuid().optional(),
})
  .extend(SiblingPosition.shape)
  .refine(exactlyOne, LOCATION_MSG)
  .refine(onePosition, 'afterId와 beforeId는 함께 쓸 수 없습니다');
export type CreatePageBody = z.input<typeof CreatePageBody>;

export const CreatePageResponse = z.object({
  page: PageDto,
  treeItem: TreeItem,
  seq: z.number().int(),
});
export type CreatePageResponse = z.infer<typeof CreatePageResponse>;

/** PATCH /pages/:id (PAGE-02, 05, UX-07). 하나 이상. 잠금은 page.lock, 나머지는 page.edit(잠긴 페이지 불가) */
export const UpdatePageBody = z
  .object({
    icon: PageIcon.nullable(),
    cover: PageCover.nullable(),
    locked: z.boolean(),
    fullWidth: z.boolean(),
    smallText: z.boolean(),
    font: PageFont,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdatePageBody = z.infer<typeof UpdatePageBody>;

export const UpdatePageResponse = z.object({ page: PageMeta, seq: z.number().int().nullable() });
export type UpdatePageResponse = z.infer<typeof UpdatePageResponse>;

/** DELETE /pages/:id → 휴지통 (하위 포함, page.trash) */
export const TrashPageResponse = z.object({
  trashBatchId: z.uuid(),
  /** 함께 휴지통으로 간 페이지 수 (하위 포함) */
  count: z.number().int().positive(),
  seq: z.number().int(),
});
export type TrashPageResponse = z.infer<typeof TrashPageResponse>;

// ── 이동 (PAGE-04) ──────────────────────────────────────

/** POST /pages/:id/move. 원래·새 부모 edit + 페이지 full. 자기·하위로는 409 PAGE_MOVE_CYCLE */
export const MovePageBody = PageLocationFields.extend(SiblingPosition.shape)
  .refine(exactlyOne, LOCATION_MSG)
  .refine(onePosition, 'afterId와 beforeId는 함께 쓸 수 없습니다');
export type MovePageBody = z.input<typeof MovePageBody>;

export const MovePageResponse = z.object({
  treeItem: TreeItem,
  from: PagePlacement,
  to: PagePlacement,
  seq: z.number().int(),
});
export type MovePageResponse = z.infer<typeof MovePageResponse>;

/** GET /pages/:id/move-preview?parentId=|teamspaceId=|private=true */
export const MovePreviewQuery = z
  .object({
    parentId: z.uuid().optional(),
    teamspaceId: z.uuid().optional(),
    private: z
      .enum(['true'])
      .transform(() => true as const)
      .optional(),
  })
  .refine(exactlyOne, LOCATION_MSG);
export type MovePreviewQuery = z.input<typeof MovePreviewQuery>;

/** 이동 미리보기 사유 (UI 문구 i18n 키로 쓴다) */
export const MOVE_PREVIEW_REASONS = [
  /** 다른 팀스페이스로: 상속된 기본 권한이 새 팀스페이스 기준으로 바뀐다 */
  'teamspace_defaults_change',
  /** 개인 공간으로: 주인 외에는 직접 부여가 있어야 본다 */
  'to_private',
  /** 개인 공간에서 팀스페이스로 */
  'from_private',
  /** 원래 위치의 상위 페이지 부여가 더는 적용되지 않는다 */
  'ancestor_grants_lost',
  /** 새 위치의 상위 페이지 부여가 새로 적용된다 */
  'ancestor_grants_gained',
  /** 상속을 끊은 하위는 자기 부여를 유지한다 */
  'restricted_descendants_kept',
] as const;
export const MovePreviewReason = z.enum(MOVE_PREVIEW_REASONS);
export type MovePreviewReason = z.infer<typeof MovePreviewReason>;

/** 이동하면 (옮겨지는 하위 전체 기준) 하나라도 볼 수 있게 되는·없게 되는 사용자 수 (PAGE-04) */
export const MovePreviewResponse = z.object({
  allowed: z.boolean(),
  /** allowed=false 이유 */
  reason: z
    .enum(['cycle', 'forbidden_target', 'too_large', 'depth', 'hidden_descendants'])
    .nullable(),
  gainedViewers: z.number().int().nonnegative(),
  lostViewers: z.number().int().nonnegative(),
  /** 바뀌는 이유 */
  reasons: z.array(MovePreviewReason),
  crossTeamspace: z.boolean(),
  /** 함께 옮겨지는 하위 페이지 수 (자기 제외) */
  descendantCount: z.number().int().nonnegative(),
  /** 내가 볼 수 없는 하위 페이지 수 (0이 아니면 옮길 수 없다) */
  hiddenDescendants: z.number().int().nonnegative(),
  /** 계산한 페이지가 상한(300)을 넘어 일부만 셌다 */
  approximate: z.boolean(),
});
export type MovePreviewResponse = z.infer<typeof MovePreviewResponse>;

// ── 복제 (PAGE-05) ──────────────────────────────────────

/** POST /pages/:id/duplicate. 위치를 안 주면 원본 바로 뒤. 직접 부여는 복사하지 않는다 */
export const DuplicatePageBody = PageLocationFields.extend({
  includeChildren: z.boolean().default(true),
}).refine(
  (v) =>
    (v.parentId === undefined && v.teamspaceId === undefined && v.private === undefined) ||
    exactlyOne(v),
  LOCATION_MSG,
);
export type DuplicatePageBody = z.input<typeof DuplicatePageBody>;

/** 500페이지 이하는 바로(sync), 넘으면 백그라운드 작업(async → job.progress/job.completed 이벤트) */
export const DuplicatePageResponse = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('sync'),
    treeItem: TreeItem,
    count: z.number().int().positive(),
    seq: z.number().int(),
  }),
  z.object({ mode: z.literal('async'), jobId: z.uuid(), count: z.number().int().positive() }),
]);
export type DuplicatePageResponse = z.infer<typeof DuplicatePageResponse>;
/** 이 수를 넘으면 비동기 */
export const DUPLICATE_SYNC_MAX = 500;

// ── 페이지 정보 (PAGE-06) ───────────────────────────────

/** GET /pages/:id/info */
export const PageInfo = z.object({
  createdAt: IsoDateTime,
  createdBy: UserRef.nullable(),
  updatedAt: IsoDateTime,
  updatedBy: UserRef.nullable(),
  /** 본문 글자 수 (공백 제외) */
  charCount: z.number().int().nonnegative(),
  /** 공백 포함 글자 수 */
  charCountWithSpaces: z.number().int().nonnegative(),
  blockCount: z.number().int().nonnegative(),
  verification: VerificationDto.nullable(),
});
export type PageInfo = z.infer<typeof PageInfo>;

/** 목록 화면(홈·최근·검색 결과 등)의 페이지 요약 */
export const PageSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  kind: PageKind,
  teamspace: z.object({ id: z.uuid(), name: z.string(), icon: z.string().nullable() }).nullable(),
  /** DB 행(kind=row)이면 그 DB (경로 표시: "DB 이름 › 행 제목", DB-06). 그 밖은 없음 */
  database: z
    .object({ id: z.uuid(), title: z.string(), icon: PageIcon.nullable() })
    .nullable()
    .optional(),
});
export type PageSummary = z.infer<typeof PageSummary>;

// ── 블록 옮기기 (BLK-06) ────────────────────────────────

/**
 * POST /pages/:id/blocks/move-to — 최상위 블록을 다른 페이지 끝으로 옮긴다.
 * 원본·대상 모두 page.edit(잠기지 않음). 본문 변경은 collab 내부 명령(append_blocks → remove_blocks)
 */
export const MoveBlocksBody = z.object({
  targetPageId: z.uuid(),
  blockIds: z.array(z.string().min(1).max(64)).min(1).max(500),
});
export type MoveBlocksBody = z.infer<typeof MoveBlocksBody>;

export const MoveBlocksResponse = z.object({
  /** 블록이 옮겨 간 페이지 */
  targetPageId: z.uuid(),
  moved: z.number().int().positive(),
  sourceDocVersion: z.number().int(),
  targetDocVersion: z.number().int(),
});
export type MoveBlocksResponse = z.infer<typeof MoveBlocksResponse>;

// ── 링크·멘션 대상 해석 (LINK-01, VER-04) ────────────────

/**
 * POST /pages/resolve {ids} — 본문의 페이지 링크·멘션을 그릴 때. 존재를 드러내지 않는다:
 * visible = 지금 볼 수 있음, trashed = 휴지통(휴지통에 가기 전 볼 수 있던 사람에게만), inaccessible = 없음·영구 삭제·권한 없음.
 * trashed + canRestore(그 페이지 full)면 `GET /trash/:pageId`로 배너·읽기 전용 화면을 연다
 */
export const ResolvePagesBody = z.object({ ids: z.array(z.uuid()).min(1).max(100) });
export type ResolvePagesBody = z.infer<typeof ResolvePagesBody>;
export const ResolvedPage = z.discriminatedUnion('state', [
  z.object({
    id: z.uuid(),
    state: z.literal('visible'),
    title: z.string(),
    icon: PageIcon.nullable(),
    kind: PageKind,
  }),
  z.object({
    id: z.uuid(),
    state: z.literal('trashed'),
    title: z.string(),
    icon: PageIcon.nullable(),
    kind: PageKind,
    /** 휴지통 화면(GET /trash/:pageId)·복원 가능 (full) */
    canRestore: z.boolean(),
  }),
  z.object({ id: z.uuid(), state: z.literal('inaccessible') }),
]);
export type ResolvedPage = z.infer<typeof ResolvedPage>;
export const ResolvePagesResponse = z.object({ items: z.array(ResolvedPage) });
export type ResolvePagesResponse = z.infer<typeof ResolvePagesResponse>;
