import type { SqlQueryable } from '../sql.js';

// DirectoryProvider (AUTH-04, WS-04). 이름·부서·직함은 디렉터리 값이 우선이다.
// 지금: DB 시드 기반(users·groups). 나중: Microsoft Graph(08 T2).

export interface DirectoryProfile {
  email: string;
  name: string;
  nameEn: string | null;
  department: string | null;
  title: string | null;
}

export interface DirectoryGroup {
  externalId: string | null;
  name: string;
  memberEmails: string[];
}

export interface DirectoryProvider {
  readonly driver: DirectoryDriver;
  getProfile(email: string): Promise<DirectoryProfile | null>;
  listGroups(workspaceId: string): Promise<DirectoryGroup[]>;
}

export type DirectoryDriver = 'seed';

export function createSeedDirectoryProvider(db: SqlQueryable): DirectoryProvider {
  return {
    driver: 'seed',
    async getProfile(email) {
      const { rows } = await db.query<{
        email: string;
        name: string;
        name_en: string | null;
        department: string | null;
        title: string | null;
      }>('SELECT email, name, name_en, department, title FROM users WHERE email = $1', [email]);
      const r = rows[0];
      return r
        ? {
            email: r.email,
            name: r.name,
            nameEn: r.name_en,
            department: r.department,
            title: r.title,
          }
        : null;
    },
    async listGroups(workspaceId) {
      const { rows } = await db.query<{
        external_id: string | null;
        name: string;
        emails: string[] | null;
      }>(
        `SELECT g.external_id, g.name, array_remove(array_agg(u.email::text ORDER BY u.email), NULL) AS emails
           FROM groups g LEFT JOIN group_members m ON m.group_id = g.id LEFT JOIN users u ON u.id = m.user_id
          WHERE g.workspace_id = $1 GROUP BY g.id ORDER BY g.name`,
        [workspaceId],
      );
      return rows.map((r) => ({
        externalId: r.external_id,
        name: r.name,
        memberEmails: r.emails ?? [],
      }));
    },
  };
}
