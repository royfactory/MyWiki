import type { DbOrTx } from '@libro/db';
import type { ResolvedPage } from '@libro/shared';
import { getPage } from '../../modules/pages/page.repo.js';
import type { PermissionService, PermSubject } from './permission.service.js';

/**
 * 페이지 참조(링크·멘션) 해석 — POST /pages/resolve와 댓글 pageRefs가 같이 쓴다.
 * 없음·영구 삭제·권한 없음은 모두 inaccessible. 휴지통 페이지는 휴지통과 무관한 역할로 볼 수 있던 사람에게만 trashed
 */
export async function resolvePages(
  db: DbOrTx,
  perms: PermissionService,
  s: PermSubject,
  ids: string[],
): Promise<ResolvedPage[]> {
  const memo = new Map();
  const items: ResolvedPage[] = [];
  for (const raw of new Set(ids.map((x) => x.toLowerCase()))) {
    const row = /^[0-9a-f-]{36}$/.test(raw) ? await getPage(db, s.workspaceId, raw) : null;
    if (row && !row.deleted_at && (await perms.pageRole(s, raw, memo))) {
      items.push({ id: raw, state: 'visible', title: row.title, icon: row.icon, kind: row.kind });
      continue;
    }
    const was = row?.deleted_at ? await perms.roleIgnoringTrash(s, raw) : null;
    if (row && was) {
      items.push({
        id: raw,
        state: 'trashed',
        title: row.title,
        icon: row.icon,
        kind: row.kind,
        canRestore: was === 'full',
      });
      continue;
    }
    items.push({ id: raw, state: 'inaccessible' });
  }
  return items;
}
