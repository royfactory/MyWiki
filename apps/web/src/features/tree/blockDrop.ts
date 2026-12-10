import type { PageDto } from '@libro/shared';
import type { QueryClient } from '@tanstack/react-query';
import type { DragEvent } from 'react';
import { ApiError } from '../../api/client';
import { qk } from '../../api/keys';
import { moveBlocks } from '../../api/pages';
import { PageDto as PageDtoSchema } from '@libro/shared';
import { api } from '../../api/client';
import { errorText, t } from '../../i18n';
import { useActiveDoc, useBlockDrag } from '../../stores/blockDrag';
import { useTreeDnd } from './dnd';

// BLK-06 편집기 블록을 사이드바의 다른 페이지 위에 놓으면 그 페이지 끝으로 옮긴다(대상 page.edit 필요, 원본에서는 지운다)

const canEdit = (p: PageDto) => p.allowedActions.includes('page.edit') && p.readOnlyReason === null;

const checks = new Map<string, Promise<boolean>>();

/** 대상 페이지 편집 가능 여부를 한 번 확인해 둔다 (끄는 동안 행마다). 놓을 때 이 결과를 기다린다 */
function checkTarget(qc: QueryClient, pageId: string): Promise<boolean> {
  const known = useBlockDrag.getState().targets[pageId];
  if (known === 'ok' || known === 'denied') return Promise.resolve(known === 'ok');
  const running = checks.get(pageId);
  if (running) return running;
  useBlockDrag.setState((s) => ({ targets: { ...s.targets, [pageId]: 'loading' } }));
  const p = qc
    .fetchQuery({
      queryKey: qk.page(pageId),
      queryFn: async () => PageDtoSchema.parse(await api('GET', `/pages/${pageId}`)),
      staleTime: 30_000,
    })
    .then((page) => canEdit(page))
    .catch(() => false)
    .then((ok) => {
      useBlockDrag.setState((s) => ({ targets: { ...s.targets, [pageId]: ok ? 'ok' : 'denied' } }));
      checks.delete(pageId);
      return ok;
    });
  checks.set(pageId, p);
  return p;
}

/** 행의 dragover: 블록을 끌고 있으면 true(처리함). 확인 중이면 일단 놓을 수 있게 둔다(빠른 끌기에서도 드롭을 놓치지 않게) */
export function blockDragOver(qc: QueryClient, pageId: string, e: DragEvent<HTMLElement>): boolean {
  const { active, targets } = useBlockDrag.getState();
  if (!active) return false;
  const status = active.sourcePageId === pageId ? 'denied' : targets[pageId];
  if (!status) void checkTarget(qc, pageId);
  const pos = status === 'denied' ? 'denied' : 'inside';
  if (pos === 'inside') {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }
  const cur = useTreeDnd.getState().target;
  if (cur?.key !== pageId || cur.pos !== pos) useTreeDnd.setState({ target: { key: pageId, pos } });
  return true;
}

/** 행의 drop: 원본 저장을 기다렸다가 서버로 옮긴다 */
export async function blockDrop(
  qc: QueryClient,
  target: { id: string; title: string },
  notify: (message: string, tone?: 'danger') => void,
): Promise<boolean> {
  const { active } = useBlockDrag.getState();
  useTreeDnd.setState({ source: null, target: null });
  if (!active) return false;
  const allowed = active.sourcePageId !== target.id && (await checkTarget(qc, target.id));
  useBlockDrag.setState({ active: null, targets: {} });
  if (!allowed) {
    if (active.sourcePageId !== target.id) notify(t('blocks.denied'), 'danger');
    return true;
  }
  try {
    // 서버는 원본의 저장된 content_json에서 블록을 찾는다 → 내 마지막 편집이 저장될 때까지 기다린다
    const doc = useActiveDoc.getState();
    if (doc.pageId === active.sourcePageId && doc.waitSaved) await doc.waitSaved();
    const res = await moveBlocks(active.sourcePageId, target.id, active.blockIds);
    void qc.invalidateQueries({ queryKey: qk.pageInfo(active.sourcePageId) });
    notify(t('blocks.moved', { count: res.moved, title: target.title || t('page.untitled') }));
  } catch (e) {
    notify(
      e instanceof ApiError && e.status === 400 ? t('blocks.moveFailed') : errorText(e),
      'danger',
    );
  }
  return true;
}
