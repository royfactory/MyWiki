import { bigint, boolean, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, id, tstz, updatedAt } from './_columns.js';

// 05 §3.11 템플릿 · 검증, §3.12 파일, §3.13 가져오기·내보내기
export const templates = pgTable('templates', {
  id: id(),
  workspaceId: uuid().notNull(),
  scope: text().$type<'builtin' | 'workspace' | 'teamspace' | 'user'>().notNull(),
  teamspaceId: uuid(),
  ownerUserId: uuid(),
  name: text().notNull(),
  description: text(),
  icon: jsonb(),
  locale: text().$type<'ko' | 'en'>(),
  title: text().notNull().default(''),
  contentJson: jsonb().$type<Record<string, unknown>>().notNull(),
  ydocState: bytea(),
  sourcePageId: uuid(),
  builtinKey: text(),
  createdBy: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pageVerifications = pgTable('page_verifications', {
  pageId: uuid().primaryKey(),
  workspaceId: uuid().notNull(),
  verifierId: uuid(),
  verifiedAt: tstz().notNull().defaultNow(),
  expiresAt: tstz(),
  contentHashAtVerify: text(),
  modifiedAfter: boolean().notNull().default(false),
  verifiedBlocks: jsonb().$type<Record<string, string>>().notNull().default({}),
  notified14dAt: tstz(),
  notifiedDueAt: tstz(),
});

export const files = pgTable('files', {
  id: id(),
  workspaceId: uuid().notNull(),
  pageId: uuid(),
  uploaderId: uuid(),
  storageKey: text().notNull(),
  name: text().notNull(),
  mime: text().notNull(),
  detectedMime: text(),
  size: bigint({ mode: 'number' }).notNull(),
  width: integer(),
  height: integer(),
  thumbKeys: jsonb().$type<Record<string, string>>(),
  status: text().$type<'pending' | 'ready' | 'rejected'>().notNull().default('pending'),
  orphanedAt: tstz(),
  createdAt: createdAt(),
});

export type IoJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';
export const importJobs = pgTable('import_jobs', {
  id: id(),
  workspaceId: uuid().notNull(),
  userId: uuid().notNull(),
  kind: text().$type<'markdown' | 'docx' | 'confluence' | 'csv'>().notNull(),
  fileId: uuid(),
  target: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  status: text().$type<IoJobStatus>().notNull().default('queued'),
  progress: integer().notNull().default(0),
  report: jsonb(),
  createdPageIds: uuid().array().notNull().default([]),
  error: text(),
  // 0006 (M5)
  sourceKey: text(),
  sourceName: text(),
  sourceSize: bigint({ mode: 'number' }),
  sourceExpiresAt: tstz(),
  errorCode: text(),
  attempts: integer().notNull().default(0),
  createdAt: createdAt(),
  finishedAt: tstz(),
});

export const exportJobs = pgTable('export_jobs', {
  id: id(),
  workspaceId: uuid().notNull(),
  userId: uuid().notNull(),
  kind: text().$type<'markdown' | 'pdf' | 'csv'>().notNull(),
  pageId: uuid(),
  options: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  status: text().$type<IoJobStatus>().notNull().default('queued'),
  progress: integer().notNull().default(0),
  resultKey: text(),
  expiresAt: tstz(),
  error: text(),
  // 0006 (M5)
  resultName: text(),
  resultSize: bigint({ mode: 'number' }),
  pageCount: integer(),
  errorCode: text(),
  attempts: integer().notNull().default(0),
  createdAt: createdAt(),
  finishedAt: tstz(),
});
