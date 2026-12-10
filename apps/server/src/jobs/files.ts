import type { Database } from '@libro/db';
import type { StorageProvider } from '@libro/providers';
import { THUMB_WIDTHS, WorkspaceSettings } from '@libro/shared';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { sql } from 'drizzle-orm';
import type { Logger } from '../common/infra/logger.js';
import type { Publisher } from '../realtime/publisher/publisher.js';
import type { JobHandler } from './runner.js';

const RASTER = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/**
 * FILE-01·02 업로드 후처리 (worker): 실제 형식 감지 → 선언과 다르면 rejected,
 * 이미지는 EXIF(위치 정보 포함) 제거 후 다시 저장, 썸네일 400/1200 webp. SVG는 래스터 썸네일만 만들고 원본은 attachment로만 준다
 */
export function fileProcessHandler(deps: {
  db: Database;
  storage: StorageProvider;
  publisher: Publisher;
  logger: Logger;
}): JobHandler {
  return async (job) => {
    const fileId = String(job.payload.fileId);
    const { rows } = await deps.db.execute<{
      id: string;
      workspace_id: string;
      uploader_id: string | null;
      storage_key: string;
      mime: string;
      size: string;
      status: string;
    }>(
      sql`SELECT id, workspace_id, uploader_id, storage_key, mime, size, status FROM files WHERE workspace_id = ${job.workspaceId} AND id = ${fileId}`,
    );
    const f = rows[0];
    if (!f || f.status !== 'pending') return;
    const settings = WorkspaceSettings.parse(
      (
        await deps.db.execute<{ settings: unknown }>(
          sql`SELECT settings FROM workspaces WHERE id = ${f.workspace_id}`,
        )
      ).rows[0]?.settings ?? {},
    );
    const head = await deps.storage.getRange(f.storage_key, 0, 4099);
    const sniffed = await fileTypeFromBuffer(head);
    const text = head.toString('utf8');
    const isSvg = !sniffed && /<svg[\s>]/i.test(text);
    const detected =
      sniffed?.mime ?? (isSvg ? 'image/svg+xml' : f.mime.startsWith('image/') ? null : f.mime);
    const declaredImage = f.mime.startsWith('image/');
    let status: 'ready' | 'rejected' = 'ready';
    let width: number | null = null;
    let height: number | null = null;
    const thumbs: Record<string, string> = {};
    if (
      declaredImage &&
      (!detected ||
        !detected.startsWith('image/') ||
        (detected !== f.mime && !(RASTER.has(detected) && RASTER.has(f.mime))))
    )
      status = 'rejected';
    else if (detected && (RASTER.has(detected) || detected === 'image/svg+xml')) {
      try {
        const buf = await deps.storage.get(f.storage_key, {
          maxBytes: settings.maxFileMb * 1024 * 1024,
        });
        const animated = detected === 'image/gif';
        if (RASTER.has(detected) && !animated) {
          // EXIF·GPS 제거: sharp는 withMetadata()를 부르지 않으면 메타데이터를 쓰지 않는다. 회전은 먼저 적용
          const img = sharp(buf, { failOn: 'error', limitInputPixels: 100_000_000 }).rotate();
          const fmt =
            detected === 'image/jpeg' ? 'jpeg' : detected === 'image/png' ? 'png' : 'webp';
          const stripped = await img.clone().toFormat(fmt).toBuffer();
          await deps.storage.put(f.storage_key, stripped, detected);
          await deps.db.execute(
            sql`UPDATE files SET size = ${stripped.length} WHERE workspace_id = ${f.workspace_id} AND id = ${f.id}`,
          );
        }
        const meta = await sharp(buf, { animated: false }).rotate().metadata();
        const rotated = (meta.orientation ?? 1) >= 5;
        width = (rotated ? meta.height : meta.width) ?? null;
        height = (rotated ? meta.width : meta.height) ?? null;
        for (const w of THUMB_WIDTHS) {
          const out = await sharp(buf, { animated: false, density: isSvg ? 144 : undefined })
            .rotate()
            .resize({ width: w, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer();
          const key = `${f.storage_key}.w${w}.webp`;
          await deps.storage.put(key, out, 'image/webp');
          thumbs[String(w)] = key;
        }
      } catch (err) {
        deps.logger.warn({ err, fileId }, 'file: 이미지 처리 실패');
        status = 'rejected';
      }
    }
    const { rows: done } = await deps.db.execute<{ id: string }>(sql`
      UPDATE files SET status = ${status}, detected_mime = ${detected}, width = ${width}, height = ${height},
             thumb_keys = ${Object.keys(thumbs).length ? JSON.stringify(thumbs) : null}::jsonb
       WHERE workspace_id = ${f.workspace_id} AND id = ${f.id} AND status = 'pending' RETURNING id`);
    if (done.length && f.uploader_id)
      await deps.publisher.run(async (_tx, ev) => {
        ev.emit(
          f.workspace_id,
          'job.completed',
          { kind: 'users', userIds: [f.uploader_id!] },
          { jobId: job.id, kind: 'file.process', fileId: f.id, status },
        );
      });
  };
}
