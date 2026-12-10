import { z } from 'zod';
import { PROVISIONAL } from '../defaults/provisional.js';

/** workspaces.settings (05 §3.2, ADM-03). 비어 있는 값은 잠정 기본값(08)으로 채운다 */
export const WorkspaceSettings = z.object({
  teamspaceCreation: z.enum(['all', 'admins']).default(PROVISIONAL.teamspaceCreation),
  maxFileMb: z.number().int().min(1).max(2048).default(PROVISIONAL.maxFileMb),
  trashDays: z.number().int().min(7).max(90).default(PROVISIONAL.trashDays),
  reviewMonths: z.number().int().min(1).max(36).default(PROVISIONAL.reviewMonths),
  emailDefault: z.boolean().default(true),
  mailAllowedDomains: z.array(z.string()).default([...PROVISIONAL.mailAllowedDomains]),
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

export const WorkspaceDto = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** ADM-03 서명된 로고 URL (없으면 null). 이전 응답에는 없을 수 있다 */
  logoUrl: z.string().nullable().optional(),
  settings: WorkspaceSettings,
});
export type WorkspaceDto = z.infer<typeof WorkspaceDto>;
