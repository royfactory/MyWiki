import { z } from 'zod';

/**
 * 사용자 UI 설정 (users.preferences.ui, 기기 사이 공유). GET /me/preferences · PATCH /me/preferences {부분}
 * 값이 없으면 기본값. 웹이 localStorage에 두던 값(테마·사이드바·DB 행 여는 방식 등)을 여기로 옮긴다
 */
export const UserPreferences = z.object({
  /** DB-06 행 여는 방식 */
  rowOpenMode: z.enum(['side', 'center', 'full']).default('side'),
  /** UX-04 테마 */
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  /** 06 §4.1 사이드바 폭(200~420)·접힘 */
  sidebarWidth: z.number().int().min(200).max(420).default(260),
  sidebarCollapsed: z.boolean().default(false),
  /** UX-07 새 페이지 기본: 작은 글씨·전체 폭 */
  smallTextDefault: z.boolean().default(false),
  fullWidthDefault: z.boolean().default(false),
});
export type UserPreferences = z.infer<typeof UserPreferences>;

export const UpdateUserPreferencesBody = z
  .object({
    rowOpenMode: z.enum(['side', 'center', 'full']),
    theme: z.enum(['system', 'light', 'dark']),
    sidebarWidth: z.number().int().min(200).max(420),
    sidebarCollapsed: z.boolean(),
    smallTextDefault: z.boolean(),
    fullWidthDefault: z.boolean(),
  })
  .partial()
  .strict();
export type UpdateUserPreferencesBody = z.infer<typeof UpdateUserPreferencesBody>;
