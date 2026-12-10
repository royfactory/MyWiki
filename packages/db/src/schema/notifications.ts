import { jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tstz, updatedAt } from './_columns.js';

// 05 §3.10 알림
export const NOTIFICATION_TYPES = [
  'mention',
  'comment_reply',
  'comment_on_followed',
  'shared',
  'access_request',
  'access_decided',
  'review_due',
  'review_expired',
  'job_done',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const notifications = pgTable('notifications', {
  id: id(),
  workspaceId: uuid().notNull(),
  userId: uuid().notNull(),
  type: text().$type<NotificationType>().notNull(),
  pageId: uuid(),
  threadId: uuid(),
  commentId: uuid(),
  actorIds: uuid().array().notNull().default([]),
  groupKey: text().notNull(),
  data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  readAt: tstz(),
  emailedAt: tstz(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const emailDigests = pgTable('email_digests', {
  id: id(),
  workspaceId: uuid().notNull(),
  userId: uuid().notNull(),
  notificationIds: uuid().array().notNull().default([]),
  sentAt: tstz().notNull().defaultNow(),
});
