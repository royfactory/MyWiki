import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import { AVATAR_MIME_TYPES, AVATAR_SIZES } from '@libro/shared';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB, SIGNER, STORAGE } from '../../common/infra/tokens.js';
import type { UrlSigner } from '../../common/security/url-signer.js';

/** AUTH-04 아바타: 정사각형으로 잘라 32/72/192px webp (메타데이터 제거) */
@Injectable()
export class AvatarService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(SIGNER) private readonly signer: UrlSigner,
  ) {}

  async set(userId: string, body: Buffer): Promise<void> {
    const type = await fileTypeFromBuffer(body);
    if (!type || !(AVATAR_MIME_TYPES as readonly string[]).includes(type.mime))
      throw new DomainError('FILE_TYPE_NOT_ALLOWED');
    const { rows } = await this.db.execute<{ avatar_version: number }>(
      sql`SELECT avatar_version FROM users WHERE id = ${userId}`,
    );
    const v = (rows[0]?.avatar_version ?? 0) + 1;
    const base = `avatars/${userId}/${v}`;
    try {
      const src = sharp(body, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate();
      for (const size of AVATAR_SIZES) {
        const out = await src
          .clone()
          .resize(size, size, { fit: 'cover', position: 'attention' })
          .webp({ quality: 85 })
          .toBuffer();
        await this.storage.put(`${base}/${size}.webp`, out, 'image/webp');
      }
    } catch (err) {
      if (err instanceof DomainError) throw err;
      throw new DomainError('FILE_TYPE_NOT_ALLOWED', '이미지를 읽을 수 없습니다');
    }
    await this.db.execute(
      sql`UPDATE users SET avatar_key = ${base}, avatar_version = ${v}, updated_at = now() WHERE id = ${userId}`,
    );
  }

  async clear(userId: string): Promise<void> {
    await this.db.execute(
      sql`UPDATE users SET avatar_key = NULL, avatar_version = avatar_version + 1, updated_at = now() WHERE id = ${userId}`,
    );
  }

  /** 서명 검증 → S3 서명 URL */
  async raw(
    userId: string,
    q: { size: number; v: number; exp: number; sig: string },
  ): Promise<string> {
    if (
      !/^[0-9a-f-]{36}$/i.test(userId) ||
      !this.signer.verify(['avatar', userId, String(q.size), String(q.v)], q.exp, q.sig)
    )
      throw new DomainError('NOT_FOUND');
    const { rows } = await this.db.execute<{
      avatar_key: string | null;
      avatar_version: number;
    }>(sql`
      SELECT avatar_key, avatar_version FROM users WHERE id = ${userId}`);
    const u = rows[0];
    if (!u?.avatar_key || u.avatar_version !== q.v) throw new DomainError('NOT_FOUND');
    return this.signer.storageUrl(
      await this.storage.presignGet(`${u.avatar_key}/${q.size}.webp`, {
        ttlSec: 3600,
        inline: true,
        contentType: 'image/webp',
      }),
    );
  }
}
