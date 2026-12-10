import type { DbOrTx } from '@libro/db';
import type { OidcClaims } from '@libro/providers';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { DomainError } from '../errors/domain-error.js';

/**
 * AUTH-02 OIDC 계정 연결 (확인 필요 5): 식별은 항상 `oid`(auth_identities.subject = oid, users.entra_oid).
 * 이메일은 **처음 연결할 때만** 쓴다 — 개발 환경에서 같은 이메일의 시드 계정(entra_oid 없음)에 oid를 붙인다.
 * 이후 이메일이 바뀌어도 같은 사람이고, 같은 이메일의 다른 oid는 다른 사람이다(새 계정, 운영).
 */
export async function linkOidcUser(
  db: DbOrTx,
  workspaceId: string,
  provider: 'entra' | 'mock-oidc',
  claims: OidcClaims,
  opts: { allowEmailLink: boolean },
): Promise<{ userId: string; created: boolean; linked: boolean }> {
  const { rows: ident } = await db.execute<{ user_id: string }>(
    sql`SELECT user_id FROM auth_identities WHERE provider = ${provider} AND subject = ${claims.oid}`,
  );
  if (ident[0]) return { userId: ident[0].user_id, created: false, linked: false };
  const { rows: byOid } = await db.execute<{ id: string }>(
    sql`SELECT id FROM users WHERE entra_oid = ${claims.oid}`,
  );
  let userId = byOid[0]?.id;
  let created = false;
  let linked = false;
  if (!userId && opts.allowEmailLink) {
    const { rows } = await db.execute<{ id: string }>(
      sql`UPDATE users SET entra_oid = ${claims.oid}, updated_at = now() WHERE email = ${claims.email} AND entra_oid IS NULL RETURNING id`,
    );
    userId = rows[0]?.id;
    linked = !!userId;
  }
  if (!userId) {
    userId = uuidv7();
    try {
      await db.execute(
        sql`INSERT INTO users (id, email, entra_oid, name) VALUES (${userId}, ${claims.email}, ${claims.oid}, ${claims.name.slice(0, 80) || claims.email})`,
      );
    } catch {
      // 같은 이메일의 다른 계정이 이미 있다 → 이메일로 합치지 않는다 (관리자 확인 필요)
      throw new DomainError('CONFLICT', '같은 이메일의 다른 계정이 있습니다');
    }
    await db.execute(
      sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${workspaceId}, ${userId}, 'member') ON CONFLICT DO NOTHING`,
    );
    created = true;
  }
  await db.execute(sql`
    INSERT INTO auth_identities (id, user_id, provider, subject, email) VALUES (${uuidv7()}, ${userId}, ${provider}, ${claims.oid}, ${claims.email})
    ON CONFLICT (provider, subject) DO NOTHING`);
  return { userId, created, linked };
}
