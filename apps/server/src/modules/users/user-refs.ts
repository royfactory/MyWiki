import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@libro/db';
import type { UserRef } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { DB, SIGNER } from '../../common/infra/tokens.js';
import { uuidArray } from '../../common/permission/permission.service.js';
import type { UrlSigner } from '../../common/security/url-signer.js';

/** 아바타 URL 유효 시간: 다음 정시 + 1시간 (같은 시간대에는 같은 URL → 브라우저 캐시) */
export const avatarExp = (now = Date.now()) => Math.ceil(now / 3_600_000) * 3_600 + 3_600;

/** 사용자 표시 정보 (UserRef) · 아바타 서명 URL (AUTH-04) */
@Injectable()
export class UserRefs {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(SIGNER) private readonly signer: UrlSigner,
  ) {}

  avatarUrl(
    u: { id: string; avatarKey: string | null; avatarVersion: number },
    size: 32 | 72 | 192 = 192,
  ): string | null {
    if (!u.avatarKey) return null;
    const exp = avatarExp();
    const sig = this.signer.sign(['avatar', u.id, String(size), String(u.avatarVersion)], exp);
    return `${this.signer.apiBase()}/users/${u.id}/avatar?size=${size}&v=${u.avatarVersion}&exp=${exp}&sig=${sig}`;
  }

  /** 워크스페이스 멤버의 UserRef (workspaceId가 첫 인자) */
  async load(
    workspaceId: string,
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, UserRef>> {
    const uniq = [...new Set(ids.filter((x): x is string => !!x))];
    const out = new Map<string, UserRef>();
    if (!uniq.length) return out;
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      avatar_key: string | null;
      avatar_version: number;
    }>(sql`
      SELECT u.id, u.name, u.avatar_key, u.avatar_version FROM users u
        JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${workspaceId}
       WHERE u.id = ANY(${uuidArray(uniq)})`);
    for (const r of rows)
      out.set(r.id, {
        id: r.id,
        name: r.name,
        avatarUrl: this.avatarUrl({
          id: r.id,
          avatarKey: r.avatar_key,
          avatarVersion: r.avatar_version,
        }),
      });
    return out;
  }

  async one(workspaceId: string, id: string | null | undefined): Promise<UserRef | null> {
    if (!id) return null;
    return (await this.load(workspaceId, [id])).get(id) ?? null;
  }
}
