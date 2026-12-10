import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { PageIcon, PageKind, TreeItem } from './page.js';
import { UserRef } from './user.js';

// VER-04 휴지통. 삭제한 묶음의 루트만 목록에 나온다. 전체 권한을 가졌던 페이지만(trash.read)

export const TrashItem = z.object({
  pageId: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  kind: PageKind,
  /** 함께 삭제된 하위 수 */
  descendantCount: z.number().int().nonnegative(),
  /** 원래 팀스페이스 (볼 수 있을 때) */
  teamspace: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  deletedAt: IsoDateTime,
  deletedBy: UserRef.nullable(),
  /** 영구 삭제 예정 시각 (워크스페이스 trashDays) */
  purgeAt: IsoDateTime,
});
export type TrashItem = z.infer<typeof TrashItem>;

/** GET /trash?q=&cursor=&limit= */
export const TrashListQuery = z.object({
  q: z.string().trim().max(200).default(''),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type TrashListQuery = z.input<typeof TrashListQuery>;
export const TrashListResponse = z.object({
  items: z.array(TrashItem),
  nextCursor: z.string().nullable(),
});
export type TrashListResponse = z.infer<typeof TrashListResponse>;

/** GET /trash/:pageId — 휴지통 페이지 링크를 열었을 때 배너 + 읽기 전용 본문 (trash.read) */
export const TrashPageDto = TrashItem.extend({
  contentJson: z.looseObject({ type: z.literal('doc') }),
});
export type TrashPageDto = z.infer<typeof TrashPageDto>;

/** POST /trash/:pageId/restore (trash.restore): 원래 부모 → 팀스페이스 최상위 → 내 개인 공간 */
export const RestoreTrashResponse = z.object({
  treeItem: TreeItem,
  /** 원래 자리로 돌아갔는가 (false면 팀스페이스 최상위나 개인 공간으로) */
  restoredToOrigin: z.boolean(),
  count: z.number().int().positive(),
  seq: z.number().int(),
});
export type RestoreTrashResponse = z.infer<typeof RestoreTrashResponse>;

/** DELETE /trash/:pageId (trash.purge) — 영구 삭제 (하위 포함, 참조 없는 첨부도) */
export const PurgeTrashResponse = z.object({
  count: z.number().int().positive(),
  seq: z.number().int(),
});
export type PurgeTrashResponse = z.infer<typeof PurgeTrashResponse>;
