import { boolean, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tstz } from './_columns.js';

// 05 §3.7 댓글 · 팔로우
export const commentThreads = pgTable('comment_threads', {
  id: id(),
  workspaceId: uuid().notNull(),
  pageId: uuid().notNull(),
  kind: text().$type<'inline' | 'block' | 'page'>().notNull(),
  anchor: jsonb().$type<{ blockId: string; start?: string; end?: string; quote?: string }>(),
  resolvedAt: tstz(),
  resolvedBy: uuid(),
  createdBy: uuid(),
  createdAt: createdAt(),
  lastCommentAt: tstz().notNull().defaultNow(),
});

export const comments = pgTable('comments', {
  id: id(),
  threadId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  pageId: uuid().notNull(),
  authorId: uuid(),
  body: jsonb().$type<Record<string, unknown>>().notNull(),
  bodyText: text().notNull().default(''),
  editedAt: tstz(),
  deletedAt: tstz(),
  createdAt: createdAt(),
});

export const pageFollowers = pgTable('page_followers', {
  pageId: uuid().notNull(),
  userId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  reason: text().$type<'created' | 'edited' | 'commented' | 'mentioned' | 'manual'>().notNull(),
  muted: boolean().notNull().default(false),
  createdAt: createdAt(),
});
