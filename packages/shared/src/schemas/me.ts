import { z } from 'zod';
import { WorkspaceRole } from '../permission/roles.js';
import { Uuid } from './common.js';

export const Locale = z.enum(['ko', 'en']);
export type Locale = z.infer<typeof Locale>;

/** GET /me, 로그인 응답의 user (AUTH-04) */
export const MeDto = z.object({
  id: Uuid,
  email: z.string(),
  name: z.string(),
  nameEn: z.string().nullable(),
  department: z.string().nullable(),
  title: z.string().nullable(),
  /** null = 브라우저 언어를 따른다 */
  locale: Locale.nullable(),
  timezone: z.string(),
  /** 서명된 아바타 URL(192px, `{base}api/v1/users/:id/avatar?…&sig=`). 없으면 null */
  avatarUrl: z.string().nullable(),
  /** 현재 워크스페이스에서의 역할 */
  role: WorkspaceRole,
  workspaceId: Uuid,
});
export type MeDto = z.infer<typeof MeDto>;

/**
 * PATCH /me (AUTH-04). 이름·부서·직함은 디렉터리 값이라 바꾸지 않는다. 언어(null = 브라우저 따름)·시간대만
 */
export const UpdateMeBody = z
  .object({
    locale: Locale.nullable(),
    /** IANA 시간대 (예: Asia/Seoul). 서버가 Intl로 다시 검증한다 */
    timezone: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$|^UTC$/),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다');
export type UpdateMeBody = z.infer<typeof UpdateMeBody>;

/**
 * PUT /me/avatar — 요청 본문은 이미지 바이트 그대로(Content-Type: image/jpeg|png|webp, 5MB 이하).
 * 서버가 정사각형으로 잘라 32/72/192px webp로 만들고 MeDto를 돌려준다. DELETE /me/avatar → MeDto
 */
export const AVATAR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_SIZES = [32, 72, 192] as const;

/** GET /users/:id/avatar (public, 서명 검증 → 302 S3). avatarUrl이 이 경로다 */
export const AvatarRawQuery = z.object({
  size: z.coerce
    .number()
    .pipe(z.union([z.literal(32), z.literal(72), z.literal(192)]))
    .default(192),
  v: z.coerce.number().int().nonnegative(),
  exp: z.coerce.number().int().positive(),
  sig: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/),
});
export type AvatarRawQuery = z.infer<typeof AvatarRawQuery>;
