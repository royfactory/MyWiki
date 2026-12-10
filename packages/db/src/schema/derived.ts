import { boolean, integer, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core';
import type { PageKind } from '@libro/shared';
import { tstz } from './_columns.js';

// 05 §3.4 파생 테이블 · §3.5 검색 (collab 저장 트랜잭션에서 갱신)
export const pageLinks = pgTable('page_links', {
  sourcePageId: uuid().notNull(),
  targetPageId: uuid().notNull(),
  blockId: text().notNull(),
  workspaceId: uuid().notNull(),
});

export const pageMentions = pgTable('page_mentions', {
  pageId: uuid().notNull(),
  userId: uuid().notNull(),
  blockId: text().notNull(),
  workspaceId: uuid().notNull(),
  firstMentionedAt: tstz().notNull().defaultNow(),
  mentionedBy: uuid(),
});

export const pageAttachments = pgTable('page_attachments', {
  pageId: uuid().notNull(),
  fileId: uuid().notNull(),
  workspaceId: uuid().notNull(),
});

export const pageHeadings = pgTable('page_headings', {
  pageId: uuid().notNull(),
  blockId: text().notNull(),
  workspaceId: uuid().notNull(),
  level: smallint().notNull(),
  text: text().notNull().default(''),
  ord: integer().notNull(),
});

export const searchDocs = pgTable('search_docs', {
  pageId: uuid().primaryKey(),
  workspaceId: uuid().notNull(),
  teamspaceId: uuid(),
  kind: text().$type<PageKind>().notNull(),
  title: text().notNull().default(''),
  bodyText: text().notNull().default(''),
  blockOffsets: integer().array().notNull().default([]),
  blockIds: text().array().notNull().default([]),
  commentText: text().notNull().default(''),
  dbText: text().notNull().default(''),
  createdBy: uuid(),
  editorIds: uuid().array().notNull().default([]),
  verified: boolean().notNull().default(false),
  updatedAt: tstz().notNull().defaultNow(),
  inheritPath: uuid().array().notNull(),
  boundaryPageId: uuid(),
  ownerUserId: uuid(),
  deleted: boolean().notNull().default(false),
});
