import type { Database } from '@libro/db';
import {
  WorkspaceSettings,
  type MeDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from '@libro/shared';
import { sql } from 'drizzle-orm';

export type AvatarUrlFn = (u: {
  id: string;
  avatarKey: string | null;
  avatarVersion: number;
}) => string | null;

/** 리포지토리 함수의 첫 인자는 workspaceId (04 §5.4) */
export async function loadMe(
  db: Database,
  workspaceId: string,
  userId: string,
  avatarUrl: AvatarUrlFn = () => null,
): Promise<MeDto | null> {
  const { rows } = await db.execute<{
    id: string;
    email: string;
    name: string;
    name_en: string | null;
    department: string | null;
    title: string | null;
    locale: 'ko' | 'en' | null;
    timezone: string;
    role: WorkspaceRole;
    avatar_key: string | null;
    avatar_version: number;
  }>(sql`
    SELECT u.id, u.email, u.name, u.name_en, u.department, u.title, u.locale, u.timezone, m.role, u.avatar_key, u.avatar_version
      FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${workspaceId}
     WHERE u.id = ${userId}`);
  const u = rows[0];
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    nameEn: u.name_en,
    department: u.department,
    title: u.title,
    locale: u.locale,
    timezone: u.timezone,
    avatarUrl: avatarUrl({ id: u.id, avatarKey: u.avatar_key, avatarVersion: u.avatar_version }),
    role: u.role,
    workspaceId,
  };
}

export async function loadWorkspace(
  db: Database,
  workspaceId: string,
  logoUrl: (ws: string, logoKey: string | null) => string | null = () => null,
): Promise<WorkspaceDto | null> {
  const { rows } = await db.execute<{
    id: string;
    name: string;
    slug: string;
    logo_key: string | null;
    settings: unknown;
  }>(sql`SELECT id, name, slug, logo_key, settings FROM workspaces WHERE id = ${workspaceId}`);
  const w = rows[0];
  return w
    ? {
        id: w.id,
        name: w.name,
        slug: w.slug,
        logoUrl: logoUrl(w.id, w.logo_key),
        settings: WorkspaceSettings.parse(w.settings ?? {}),
      }
    : null;
}

/** 사용자의 활성 워크스페이스 (MVP는 하나, WS-01) */
export async function primaryWorkspaceOf(db: Database, userId: string): Promise<string | null> {
  // tenant-scope: 워크스페이스를 정하기 전(로그인) — 사용자 본인의 멤버십만
  const { rows } = await db.execute<{ workspace_id: string }>(sql`
    SELECT m.workspace_id FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.user_id = ${userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL
     ORDER BY m.joined_at LIMIT 1`);
  return rows[0]?.workspace_id ?? null;
}
