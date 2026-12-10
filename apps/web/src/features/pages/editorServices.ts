import type { EditorServices, PageRefInfo } from '@libro/editor/react';
import type { PageDto, TreeItem } from '@libro/shared';
import { useToast } from '@libro/ui';
import { useQueryClient } from '@tanstack/react-query';
import { createElement, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { fileUrl, uploadFile } from '../../api/files';
import { qk } from '../../api/keys';
import { usePageRef } from '../../api/pageRefs';
import { findTreeItem, upsertTreeItem } from '../../api/tree-cache';
import { LANGUAGE, t } from '../../i18n';
import { openShare } from '../sharing/store';
import { appPath, appUrl, BASE } from '../../lib/basePath';
import { useSession } from '../../stores/session';
import { newPage } from '../tree/actions';
import { useBlockDrag } from '../../stores/blockDrag';
import { suggestMentions } from '../../api/mentions';
import { useUi } from '../../stores/ui';
import { useCommentsUi } from '../comments/store';
import { useLightbox } from '../../stores/lightbox';
import { createDatabase } from '../../api/databases';
import { DatabaseView } from '../database/DatabaseView';

export { useLightbox };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** 붙여넣은 URL이 이 앱의 페이지 주소인가 (같은 origin + base + p/<uuid>, 또는 상대 /p/<uuid>) */
export function internalPageIdFromUrl(
  raw: string,
  origin = location.origin,
  base = BASE,
): string | null {
  let u: URL;
  try {
    u = new URL(raw, origin);
  } catch {
    return null;
  }
  if (u.origin !== origin) return null;
  const path = u.pathname.startsWith(base) ? `/${u.pathname.slice(base.length)}` : u.pathname;
  const m = /^\/p\/([^/?#]+)$/.exec(path);
  return m && UUID.test(m[1]!) ? m[1]!.toLowerCase() : null;
}

/** 페이지 참조 표시 정보: POST /pages/resolve(권한·휴지통 반영). 응답 전엔 트리 캐시로 먼저 보여 준다 */
export function usePageRefInfo(pageId: string | null): PageRefInfo | undefined {
  const qc = useQueryClient();
  const resolved = usePageRef(pageId);
  if (!pageId) return undefined;
  if (resolved) return resolved;
  const cached: TreeItem | undefined = findTreeItem(qc, pageId);
  return cached
    ? {
        title: cached.title,
        emoji: cached.icon?.type === 'emoji' ? cached.icon.value : null,
        iconFileId: cached.icon?.type === 'file' ? cached.icon.fileId : null,
        missing: false,
      }
    : undefined;
}

/** LINK-01 볼 수 없는 사람을 멘션했다: 안내 + (공유 권한이 있으면) "공유하기"로 공유 대화상자를 그 사람으로 연다 */
export function mentionCannotView(
  toast: ReturnType<typeof useToast>,
  pageId: string,
  u: { id: string; name: string },
  canShare: boolean,
) {
  toast.show({
    message: t('mention.cannotViewShare', { name: u.name }),
    ...(canShare
      ? {
          action: {
            label: t('mention.share'),
            onClick: () => openShare(pageId, { type: 'user', id: u.id, name: u.name }),
          },
        }
      : {}),
  });
}

/** 이 페이지의 편집기가 웹에 기대는 것들 (@libro/editor/react EditorServices) */
export function usePageEditorServices(page: PageDto | undefined): EditorServices | null {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const me = useSession((s) => s.me);
  const pageId = page?.id;
  const canCreateChild = !!page?.allowedActions.includes('page.create_child');
  const canComment = !!page?.allowedActions.includes('comment.create');
  const canShare = !!page?.allowedActions.includes('page.share');
  const canEdit = !!page?.allowedActions.includes('page.edit');
  return useMemo(() => {
    if (!pageId) return null;
    return {
      lang: LANGUAGE,
      pageId,
      userId: me?.id,
      resolveFileUrl: (id, variant) => fileUrl(id, variant ?? 'original'),
      uploadFile: async (file, onProgress, signal) => {
        const f = await uploadFile(pageId, file, onProgress, signal);
        return {
          fileId: f.id,
          name: f.name,
          size: f.size,
          mime: f.mime,
          width: f.width,
          height: f.height,
        };
      },
      ...(canCreateChild ? { createSubpage: () => newPage(qc, { parentId: pageId }) } : {}),
      // DB-01 /데이터베이스: 이 페이지 아래 전체 페이지 DB, /표·/보드: 인라인 DB (블록이 있는 페이지 권한 상속)
      ...(canCreateChild
        ? {
            createDatabasePage: async () => {
              const res = await createDatabase({ parentId: pageId, view: 'table' });
              qc.setQueryData(qk.database(res.database.id), res.database);
              if (res.treeItem) upsertTreeItem(qc, res.treeItem);
              return res.database.id;
            },
          }
        : {}),
      ...(canEdit
        ? {
            createInlineDatabase: async (view: 'table' | 'board') => {
              const res = await createDatabase({ inlineIn: pageId, view });
              qc.setQueryData(qk.database(res.database.id), res.database);
              return { databaseId: res.database.id, viewId: res.database.views[0]?.id ?? null };
            },
          }
        : {}),
      renderDatabase: ({ databaseId, viewId, onViewChange }) =>
        createElement(DatabaseView, { databaseId, inline: true, viewId, onViewChange }),
      usePageInfo: usePageRefInfo,
      navigate: (p) => nav(p),
      pageHref: (id) => appPath(`/p/${id}`),
      blockLinkUrl: (blockId) => appUrl(`/p/${pageId}#b-${blockId}`),
      internalPageId: (u) => internalPageIdFromUrl(u),
      notify: (message, tone) => toast.show({ message, ...(tone ? { tone } : {}) }),
      onMentionCannotView: (u) => mentionCannotView(toast, pageId, u, canShare),
      openImage: (fileId, alt) => useLightbox.setState({ image: { fileId, alt } }),
      suggestMentions: (q, signal) => suggestMentions(q, pageId, signal),
      ...(canComment
        ? {
            onComment: (target) => {
              useCommentsUi.getState().startDraft(pageId, target);
              // 여백 카드가 없는 좁은 화면이면 우측 패널에서 쓴다
              if (!document.querySelector('[data-margin-threads]'))
                useUi.getState().setRightPanel('comments');
            },
          }
        : {}),
      onOpenThread: (threadId) => {
        useCommentsUi.getState().open(pageId, threadId);
        if (!document.querySelector('[data-margin-threads]'))
          useUi.getState().setRightPanel('comments');
      },
      onBlocksDrag: (blockIds) =>
        useBlockDrag.setState(
          blockIds
            ? { active: { sourcePageId: pageId, blockIds }, targets: {} }
            : { active: null, targets: {} },
        ),
    };
  }, [pageId, me?.id, canCreateChild, canComment, canShare, canEdit, nav, qc, toast]);
}

export const pageQueryKey = qk.page;

/** 읽기 전용 미리 보기(버전·휴지통·템플릿)용: 하위 페이지·댓글 없이 */
export function useReadOnlyServices(pageId: string): EditorServices | null {
  const stub = useMemo(() => ({ id: pageId, allowedActions: [] }) as unknown as PageDto, [pageId]);
  return usePageEditorServices(stub);
}
