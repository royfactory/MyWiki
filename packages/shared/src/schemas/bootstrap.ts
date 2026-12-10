import { z } from 'zod';
import { TeamspaceMemberRole, TeamspaceVisibility } from '../permission/roles.js';
import { PageIcon } from './page.js';
import { MeDto } from './me.js';
import { WorkspaceDto } from './workspace.js';

/** 사이드바 팀스페이스 항목 */
export const BootstrapTeamspace = z.object({
  id: z.uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  visibility: TeamspaceVisibility,
  /** 내 팀스페이스 역할. 공개 팀스페이스 비멤버면 null */
  myRole: TeamspaceMemberRole.nullable(),
  sortKey: z.string(),
  archived: z.boolean(),
  /** QA B3: 사이드바에서 숨긴 팀스페이스 (목록에는 남겨 다시 보이게 할 수 있게) */
  hidden: z.boolean(),
});
export type BootstrapTeamspace = z.infer<typeof BootstrapTeamspace>;

export const BootstrapFavorite = z.object({
  pageId: z.uuid(),
  title: z.string(),
  icon: PageIcon.nullable(),
  sortKey: z.string(),
});
export type BootstrapFavorite = z.infer<typeof BootstrapFavorite>;

/** GET /bootstrap (04 §9.3) */
export const BootstrapResponse = z.object({
  me: MeDto,
  workspace: WorkspaceDto,
  teamspaces: z.array(BootstrapTeamspace),
  favorites: z.array(BootstrapFavorite),
  unreadNotifications: z.number().int().nonnegative(),
  /** 이벤트 WS 시작 커서 (워크스페이스 마지막 seq) */
  eventCursor: z.number().int().nonnegative(),
});
export type BootstrapResponse = z.infer<typeof BootstrapResponse>;
