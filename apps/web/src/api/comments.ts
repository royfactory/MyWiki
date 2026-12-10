import {
  CommentMutationResponse,
  CreateCommentResponse,
  ThreadListResponse,
  ThreadMutationResponse,
  type CommentDoc,
  type CommentDto,
  type CreateCommentBody,
  type ThreadDto,
} from '@libro/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { seedPageRefs } from './pageRefs';
import { api } from './client';
import { qk } from './keys';

// CMT-01~03 (04 §8.5). 목록은 열린 것·해결된 것 모두 받아 화면에서 거른다. 이벤트로 캐시를 고친다(멱등: id로 바꿔 끼움)

export function useThreads(pageId: string | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.comments(pageId ?? ''),
    enabled: !!pageId,
    queryFn: async () => {
      const items = ThreadListResponse.parse(
        await api('GET', `/pages/${pageId}/comments?status=all`),
      ).items;
      // 본문 페이지 멘션은 서버가 내 권한으로 푼 것(pageRefs)을 캐시에 (M2 보안 M-2)
      for (const t of items) for (const c of t.comments) seedPageRefs(qc, c.pageRefs);
      return items;
    },
    staleTime: 60_000,
  });
}

export const createComment = async (pageId: string, body: CreateCommentBody) =>
  CreateCommentResponse.parse(await api('POST', `/pages/${pageId}/comments`, { body }));
export const editComment = async (id: string, body: CommentDoc) =>
  CommentMutationResponse.parse(await api('PATCH', `/comments/${id}`, { body: { body } }));
export const deleteComment = async (id: string) =>
  CommentMutationResponse.parse(await api('DELETE', `/comments/${id}`));
export const resolveThread = async (id: string) =>
  ThreadMutationResponse.parse(await api('POST', `/comment-threads/${id}/resolve`));
export const reopenThread = async (id: string) =>
  ThreadMutationResponse.parse(await api('POST', `/comment-threads/${id}/reopen`));

/** 스레드 넣기·바꾸기 (같은 id면 교체) */
export function upsertThread(qc: QueryClient, thread: ThreadDto) {
  qc.setQueryData<ThreadDto[]>(qk.comments(thread.pageId), (list) => {
    if (!list) return list;
    const i = list.findIndex((t) => t.id === thread.id);
    if (i < 0) return [...list, thread];
    const next = [...list];
    next[i] = thread;
    return next;
  });
}

/** 댓글 넣기·바꾸기 (같은 id면 교체, 시간 순) */
export function upsertComment(qc: QueryClient, comment: CommentDto, thread?: ThreadDto) {
  if (thread) {
    upsertThread(qc, thread);
    return;
  }
  qc.setQueryData<ThreadDto[]>(qk.comments(comment.pageId), (list) =>
    list?.map((t) => {
      if (t.id !== comment.threadId) return t;
      const has = t.comments.some((c) => c.id === comment.id);
      const comments = has
        ? t.comments.map((c) => (c.id === comment.id ? comment : c))
        : [...t.comments, comment];
      return {
        ...t,
        comments: comments.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
        lastCommentAt: comment.createdAt > t.lastCommentAt ? comment.createdAt : t.lastCommentAt,
      };
    }),
  );
}

/** 캐시에 이미 있는 댓글인가 (이벤트를 두 번 받아도 안내를 한 번만) */
export function findComment(qc: QueryClient, pageId: string, id: string): CommentDto | undefined {
  for (const t of qc.getQueryData<ThreadDto[]>(qk.comments(pageId)) ?? []) {
    const c = t.comments.find((x) => x.id === id);
    if (c) return c;
  }
  return undefined;
}
