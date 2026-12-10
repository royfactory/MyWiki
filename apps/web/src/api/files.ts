import {
  CompleteUploadResponse,
  CreateUploadResponse,
  FileUrlResponse,
  type FileDto,
} from '@libro/shared';
import { api, ApiError } from './client';
import { viaBasePath } from '../lib/basePath';

// FILE-01~03: POST /files/uploads → 서명 URL로 PUT(진행률·취소) → POST /files/:id/complete.
// 표시: GET /files/:id/url → 짧은 서명 경로({base}api/v1/files/:id/raw?sig=&exp=)를 <img src>에 바로 쓴다

/** 서명 PUT. fetch는 업로드 진행률을 못 주므로 XHR */
export function putWithProgress(
  url: string,
  file: Blob,
  headers: Record<string, string>,
  onProgress: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) {
      // 브라우저가 정하는 헤더는 넣지 않는다
      if (k.toLowerCase() === 'content-length' || k.toLowerCase() === 'host') continue;
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.status, 'UPLOAD_FAILED', 'upload failed'));
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'network error'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

export async function uploadFile(
  pageId: string,
  file: File,
  onProgress: (ratio: number) => void = () => {},
  signal?: AbortSignal,
): Promise<FileDto> {
  const mime = file.type || 'application/octet-stream';
  const created = CreateUploadResponse.parse(
    await api('POST', '/files/uploads', {
      body: { pageId, name: file.name, size: file.size, mime },
      ...(signal ? { signal } : {}),
    }),
  );
  await putWithProgress(
    viaBasePath(created.upload.url),
    file,
    created.upload.headers,
    onProgress,
    signal,
  );
  onProgress(1);
  return CompleteUploadResponse.parse(
    await api('POST', `/files/${created.file.id}/complete`, signal ? { signal } : {}),
  );
}

type Variant = 'original' | 'thumb400' | 'thumb1200';
const cache = new Map<string, { url: string; until: number }>();

/** 서명 URL (만료 30초 전까지 재사용). 썸네일이 아직 없으면 원본으로 */
export async function fileUrl(
  fileId: string,
  variant: Variant = 'original',
  disposition?: 'inline' | 'attachment',
): Promise<string> {
  const key = `${fileId}:${variant}:${disposition ?? ''}`;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.url;
  const q = new URLSearchParams({ variant });
  if (disposition) q.set('disposition', disposition);
  let res;
  try {
    res = FileUrlResponse.parse(await api('GET', `/files/${fileId}/url?${q}`));
  } catch (e) {
    if (variant !== 'original') return fileUrl(fileId, 'original', disposition);
    throw e;
  }
  const url = viaBasePath(res.url);
  cache.set(key, { url, until: new Date(res.expiresAt).getTime() - 30_000 });
  return url;
}
