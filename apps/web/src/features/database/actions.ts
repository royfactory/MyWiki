import type { PageLocation } from '@libro/shared';
import type { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { createDatabase } from '../../api/databases';
import { qk } from '../../api/keys';
import { upsertTreeItem } from '../../api/tree-cache';
import { useTreeStore } from '../../stores/tree';

// DB-01 사이드바 메뉴 "새 데이터베이스"·"CSV로 데이터베이스 만들기" (DB-08)

/** 새 전체 페이지 DB ("이름" 속성 + 표 보기 + 빈 행 3개는 서버가 만든다) */
export async function newDatabase(qc: QueryClient, to: PageLocation): Promise<string> {
  const res = await createDatabase({ ...to, view: 'table' });
  qc.setQueryData(qk.database(res.database.id), res.database);
  if (res.treeItem) upsertTreeItem(qc, res.treeItem);
  const store = useTreeStore.getState();
  if (to.parentId) store.setExpanded(to.parentId, true);
  if (to.teamspaceId) store.setExpanded(`ts:${to.teamspaceId}`, true);
  if (to.private) store.setExpanded('private', true);
  return res.database.id;
}

/** CSV 가져오기 대화상자 (새 DB 위치) */
export const useDbDialogs = create<{ csvNew: PageLocation | null; open: boolean; n: number }>(
  () => ({ csvNew: null, open: false, n: 0 }),
);
export const openCsvImport = (to: PageLocation) =>
  useDbDialogs.setState((s) => ({ csvNew: to, open: true, n: s.n + 1 }));
