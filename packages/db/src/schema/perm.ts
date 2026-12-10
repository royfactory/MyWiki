import { boolean, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { GrantSubjectType, PageRole } from '@libro/shared';
import { createdAt, id, tstz } from './_columns.js';

// 05 §3.6 권한
export const pageGrants = pgTable('page_grants', {
  id: id(),
  workspaceId: uuid().notNull(),
  pageId: uuid().notNull(),
  subjectType: text().$type<GrantSubjectType>().notNull(),
  subjectId: uuid().notNull(),
  role: text().$type<PageRole>().notNull(),
  copiedFromInherit: boolean().notNull().default(false),
  createdBy: uuid(),
  createdAt: createdAt(),
});

export const accessRequests = pgTable('access_requests', {
  id: id(),
  workspaceId: uuid().notNull(),
  pageId: uuid().notNull(),
  requesterId: uuid().notNull(),
  reason: text(),
  status: text().$type<'pending' | 'approved' | 'denied'>().notNull().default('pending'),
  decidedBy: uuid(),
  decidedRole: text().$type<PageRole>(),
  createdAt: createdAt(),
  decidedAt: tstz(),
});
