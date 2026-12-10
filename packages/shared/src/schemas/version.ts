import { z } from 'zod';
import { IsoDateTime } from './common.js';
import { UserRef } from './user.js';

// VER-01~03 버전 기록 (04 §6.5). 스냅샷: 유휴 10분 / 연속 30분 / 복원·가져오기 직전 (D-VER01)

export const VersionReason = z.enum([
  'idle',
  'interval',
  'before_restore',
  'before_import',
  'manual',
]);
export type VersionReason = z.infer<typeof VersionReason>;

export const VersionDto = z.object({
  id: z.uuid(),
  pageId: z.uuid(),
  title: z.string(),
  reason: VersionReason,
  /** 그 사이 편집한 사람 */
  editors: z.array(UserRef),
  createdAt: IsoDateTime,
});
export type VersionDto = z.infer<typeof VersionDto>;

/** GET /pages/:id/versions?cursor=&limit= (version.read), 최신 순 */
export const VersionListResponse = z.object({
  items: z.array(VersionDto),
  nextCursor: z.string().nullable(),
});
export type VersionListResponse = z.infer<typeof VersionListResponse>;

/** GET /versions/:id — 미리 보기(읽기 전용) */
export const VersionDetailDto = VersionDto.extend({
  contentJson: z.looseObject({ type: z.literal('doc') }),
});
export type VersionDetailDto = z.infer<typeof VersionDetailDto>;

/** GET /versions/:id/diff?against=current|<versionId> — blockId로 블록을 맞추고 블록 안 글자를 비교 (VER-03) */
export const VersionDiffQuery = z.object({ against: z.string().max(40).default('current') });
export type VersionDiffQuery = z.input<typeof VersionDiffQuery>;

export const DiffOp = z.object({ op: z.enum(['equal', 'insert', 'delete']), text: z.string() });
export const DiffBlock = z.object({
  blockId: z.string().nullable(),
  type: z.string(),
  /** added = 비교 대상(새 쪽)에만, removed = 이 버전(옛 쪽)에만 */
  status: z.enum(['same', 'changed', 'added', 'removed']),
  ops: z.array(DiffOp),
});
export type DiffBlock = z.infer<typeof DiffBlock>;
export const VersionDiffResponse = z.object({
  /** 옛 쪽 = 이 버전, 새 쪽 = against */
  from: z.uuid(),
  to: z.string(),
  blocks: z.array(DiffBlock),
});
export type VersionDiffResponse = z.infer<typeof VersionDiffResponse>;

/**
 * POST /versions/:id/restore (version.restore, 잠긴 페이지 불가). 현재 내용을 before_restore 스냅샷으로 남기고
 * 본문·제목을 공동 편집 문서에 반영한다(권한·위치·하위는 그대로). 열린 클라이언트는 상태 메시지 `restored`를 받는다
 */
export const RestoreVersionResponse = z.object({
  docVersion: z.number().int(),
  snapshotId: z.uuid().nullable(),
});
export type RestoreVersionResponse = z.infer<typeof RestoreVersionResponse>;
