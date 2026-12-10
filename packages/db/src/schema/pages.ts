import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import type { PageCover, PageFont, PageIcon, PageKind } from '@libro/shared';
import { bytea, createdAt, id, tstz, updatedAt } from './_columns.js';

// 05 §3.3 페이지 트리 · 본문 · 버전
export const pages = pgTable('pages', {
  id: id(),
  workspaceId: uuid().notNull(),
  teamspaceId: uuid(),
  ownerUserId: uuid(),
  parentId: uuid(),
  sortKey: text().notNull(),
  kind: text().$type<PageKind>().notNull().default('page'),
  databaseId: uuid(),
  isInlineDb: boolean().notNull().default(false),
  title: text().notNull().default(''),
  icon: jsonb().$type<PageIcon>(),
  cover: jsonb().$type<PageCover>(),
  fullWidth: boolean().notNull().default(false),
  smallText: boolean().notNull().default(false),
  font: text().$type<PageFont>().notNull().default('default'),
  lockedAt: tstz(),
  lockedBy: uuid(),
  inherit: boolean().notNull().default(true),
  boundaryPageId: uuid(),
  inheritPath: uuid().array().notNull(),
  ancestorIds: uuid().array().notNull().default([]),
  depth: smallint().notNull().default(0),
  templateSourceId: uuid(),
  createdBy: uuid(),
  updatedBy: uuid(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: tstz(),
  deletedBy: uuid(),
  trashBatchId: uuid(),
  trashOrigin: jsonb().$type<{
    parentId: string | null;
    teamspaceId: string | null;
    sortKey: string;
  }>(),
});

export const pageDocuments = pgTable('page_documents', {
  pageId: uuid().primaryKey(),
  workspaceId: uuid().notNull(),
  ydocState: bytea().notNull(),
  contentJson: jsonb().$type<Record<string, unknown>>().notNull(),
  textContent: text().notNull().default(''),
  docVersion: bigint({ mode: 'number' }).notNull().default(0),
  byteSize: integer().notNull().default(0),
  contentHash: text(),
  schemaVersion: integer().notNull().default(1),
  updatedAt: updatedAt(),
  updatedBy: uuid(),
});

export type VersionReason = 'idle' | 'interval' | 'before_restore' | 'before_import' | 'manual';
export const pageVersions = pgTable('page_versions', {
  id: id(),
  pageId: uuid().notNull(),
  workspaceId: uuid().notNull(),
  ydocState: bytea().notNull(),
  contentJson: jsonb().$type<Record<string, unknown>>().notNull(),
  title: text().notNull().default(''),
  contentHash: text().notNull(),
  editors: uuid().array().notNull().default([]),
  reason: text().$type<VersionReason>().notNull(),
  createdAt: createdAt(),
});

export const versionAttachments = pgTable('version_attachments', {
  versionId: uuid().notNull(),
  fileId: uuid().notNull(),
});

/** 영구 삭제된 페이지 ID (0003, 트리거가 남긴다) */
export const pageTombstones = pgTable('page_tombstones', {
  id: uuid().primaryKey(),
  workspaceId: uuid().notNull(),
  purgedAt: tstz().notNull().defaultNow(),
});
